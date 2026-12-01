-- Make repeated cancellation report an intervening provider event as review,
-- rather than telling the Owner that the attempt remains plainly canceled.
CREATE OR REPLACE FUNCTION public.gphkm_cancel_customer_stripe_topup(
  target_attempt_id text,
  target_checkout_session_id text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public SET TimeZone = 'UTC' AS $$
DECLARE
  actor_id text := nullif(current_setting('app.user_id', true), '');
  org_id text := nullif(current_setting('app.organization_id', true), '');
  attempt_org text;
  attempt_row public.payment_attempt%ROWTYPE;
BEGIN
  IF actor_id IS NULL OR org_id IS NULL
     OR target_attempt_id IS NULL OR target_attempt_id !~ '^[0-9a-f-]{36}$'
     OR target_checkout_session_id IS NULL OR target_checkout_session_id !~ '^cs_[A-Za-z0-9_]+$'
     OR NOT public.gphkm_is_active_org_owner(org_id, actor_id) THEN
    RAISE EXCEPTION 'wallet top-up unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT organization_id INTO attempt_org FROM public.payment_attempt
    WHERE id = target_attempt_id AND provider = 'STRIPE';
  IF attempt_org IS DISTINCT FROM org_id THEN
    RAISE EXCEPTION 'wallet top-up unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gphkm:wallet-risk:' || org_id, 0));
  PERFORM 1 FROM public.organization WHERE id = org_id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT public.gphkm_is_active_org_owner(org_id, actor_id) THEN
    RAISE EXCEPTION 'wallet top-up unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO attempt_row FROM public.payment_attempt
    WHERE id = target_attempt_id AND organization_id = org_id AND provider = 'STRIPE' FOR UPDATE;
  IF NOT FOUND OR attempt_row.provider_checkout_session_id IS DISTINCT FROM target_checkout_session_id THEN
    RAISE EXCEPTION 'wallet top-up requires payment review' USING ERRCODE = '23514';
  END IF;
  IF attempt_row.state = 'CANCELED' THEN
    IF EXISTS (SELECT 1 FROM public.provider_event e WHERE e.payment_attempt_id = attempt_row.id)
       OR EXISTS (SELECT 1 FROM public.stripe_reconciliation_case c
         WHERE c.payment_attempt_id = attempt_row.id AND c.state = 'OPEN') THEN
      RETURN 'REVIEW';
    END IF;
    RETURN 'CANCELED';
  END IF;
  IF attempt_row.state NOT IN ('CREATED', 'PENDING') OR attempt_row.provider_payment_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.provider_event e WHERE e.payment_attempt_id = attempt_row.id) THEN
    RAISE EXCEPTION 'wallet top-up requires payment review' USING ERRCODE = '23514';
  END IF;
  UPDATE public.payment_attempt SET state = 'CANCELED', updated_at = clock_timestamp()
    WHERE id = attempt_row.id;
  INSERT INTO public.audit_event(id, organization_id, actor_user_id, action, target_type, target_id, reason_code, metadata)
  VALUES (gen_random_uuid()::text, org_id, actor_id, 'CUSTOMER_WALLET_TOPUP_CANCELED', 'PAYMENT_ATTEMPT', attempt_row.id,
    'STRIPE_CHECKOUT_SESSION_EXPIRED', jsonb_build_object('provider', 'STRIPE', 'amountMinor', attempt_row.amount_minor::text));
  RETURN 'CANCELED';
END;
$$;

-- Older verified provider rows predate Stripe event creation-time storage.
-- Server receipt time is the only available historical settlement timestamp;
-- Finance still requires a fresh exact Session/PaymentIntent snapshot.
UPDATE public.provider_event e SET stripe_event_created_at = e.received_at
FROM public.payment_attempt a
WHERE e.payment_attempt_id = a.id AND a.state = 'CANCELED'
  AND e.provider = 'STRIPE' AND e.state = 'RECONCILIATION_REQUIRED'
  AND e.event_type IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded')
  AND e.stripe_event_created_at IS NULL;

-- A canceled-top-up settlement is only valid against an actual refreshed time
-- and the latest refresh token. The payment-attempt lock in the resolver
-- serializes this check with the refresh-start command.
CREATE OR REPLACE FUNCTION public.gphkm_canceled_topup_decision_require_latest_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  snapshot_refresh_id text;
  snapshot_refreshed_at text;
  latest_refresh_id text;
BEGIN
  SELECT facts->>'refreshId', facts->>'refreshedAt'
    INTO snapshot_refresh_id, snapshot_refreshed_at
    FROM public.stripe_finance_snapshot
    WHERE id = NEW.snapshot_id AND payment_attempt_id = NEW.payment_attempt_id;
  SELECT id INTO latest_refresh_id FROM public.stripe_finance_refresh
    WHERE payment_attempt_id = NEW.payment_attempt_id
    ORDER BY started_at DESC, id DESC LIMIT 1;
  IF snapshot_refresh_id IS NULL OR snapshot_refresh_id IS DISTINCT FROM latest_refresh_id
     OR snapshot_refreshed_at IS NULL THEN
    RAISE EXCEPTION 'Use the latest complete Stripe provider refresh for canceled top-up resolution' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Hold the staff authority lock through settlement commit so a concurrent
-- Finance deactivation cannot complete during the wallet-risk wait and still
-- allow the actor's old session to post a credit.
CREATE FUNCTION public.gphkm_canceled_topup_decision_require_active_finance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('staff-active-admins', 0));
  IF NOT public.gphkm_is_active_staff(NEW.actor_user_id, 'FINANCE') THEN
    RAISE EXCEPTION 'Active Finance permission is required for canceled top-up settlement' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_canceled_topup_decision_require_active_finance() FROM PUBLIC;
CREATE TRIGGER stripe_canceled_topup_decision_require_active_finance
  BEFORE INSERT ON public.stripe_canceled_topup_decision
  FOR EACH ROW EXECUTE FUNCTION public.gphkm_canceled_topup_decision_require_active_finance();
