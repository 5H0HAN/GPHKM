-- A customer may expire only the exact pending Checkout Session after the
-- Stripe API confirms it is expired. This narrow command serializes against
-- checkout creation, Finance decisions, and webhook processing.
ALTER TABLE public.provider_event ADD COLUMN stripe_event_created_at timestamptz;

CREATE FUNCTION public.gphkm_customer_can_recover_stripe_topup(target_attempt_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor_id text := nullif(current_setting('app.user_id', true), '');
  org_id text := nullif(current_setting('app.organization_id', true), '');
BEGIN
  IF actor_id IS NULL OR org_id IS NULL OR target_attempt_id IS NULL
     OR target_attempt_id !~ '^[0-9a-f-]{36}$'
     OR NOT public.gphkm_is_active_org_owner(org_id, actor_id) THEN
    RAISE EXCEPTION 'wallet top-up unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.payment_attempt a
    WHERE a.id = target_attempt_id AND a.organization_id = org_id AND a.provider = 'STRIPE'
      AND a.state IN ('CREATED', 'PENDING') AND a.provider_checkout_session_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.provider_event e WHERE e.payment_attempt_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM public.stripe_reconciliation_case c
        WHERE c.payment_attempt_id = a.id AND c.state = 'OPEN')
  );
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_customer_can_recover_stripe_topup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_customer_can_recover_stripe_topup(text) TO gphkm_runtime;

CREATE FUNCTION public.gphkm_cancel_customer_stripe_topup(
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
  IF attempt_row.state = 'CANCELED' THEN RETURN 'CANCELED'; END IF;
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
REVOKE ALL ON FUNCTION public.gphkm_cancel_customer_stripe_topup(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_cancel_customer_stripe_topup(text,text) TO gphkm_runtime;

-- A verified paid event arriving after customer cancellation is contradictory
-- evidence. Record it and open the existing Finance case path without crediting
-- the wallet or silently settling a session the customer was told was canceled.
ALTER FUNCTION public.gphkm_process_stripe_event(text,text,text,text,text,text,text,numeric,text,text,timestamptz,text,text)
  RENAME TO gphkm_process_stripe_event_before_customer_topup_recovery;
REVOKE ALL ON FUNCTION public.gphkm_process_stripe_event_before_customer_topup_recovery(text,text,text,text,text,text,text,numeric,text,text,timestamptz,text,text)
  FROM PUBLIC, gphkm_runtime, gphkm_webhook;

CREATE FUNCTION public.gphkm_process_stripe_event(
  target_event_id text,
  target_event_type text,
  target_payload_hash text,
  target_object_id text,
  target_attempt_id text,
  target_checkout_session_id text,
  target_payment_intent_id text,
  target_amount_minor numeric,
  target_currency text,
  target_payment_status text,
  target_event_created_at timestamptz,
  target_dispute_status text,
  target_dispute_id text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public SET TimeZone = 'UTC' AS $$
DECLARE
  target_organization_id text;
  attempt_row public.payment_attempt%ROWTYPE;
  event_row public.provider_event%ROWTYPE;
  inserted integer;
BEGIN
  IF target_event_type IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded')
     AND target_payment_status = 'paid' THEN
    SELECT a.organization_id INTO target_organization_id
      FROM public.payment_attempt a
      WHERE (target_attempt_id IS NOT NULL AND a.id = target_attempt_id)
         OR (target_checkout_session_id IS NOT NULL AND a.provider_checkout_session_id = target_checkout_session_id)
      ORDER BY CASE WHEN a.id = target_attempt_id THEN 0 ELSE 1 END LIMIT 1;
    IF target_organization_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('gphkm:wallet-risk:' || target_organization_id, 0));
      SELECT * INTO attempt_row FROM public.payment_attempt a
        WHERE (target_attempt_id IS NOT NULL AND a.id = target_attempt_id)
           OR (target_checkout_session_id IS NOT NULL AND a.provider_checkout_session_id = target_checkout_session_id)
        ORDER BY CASE WHEN a.id = target_attempt_id THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;

      IF FOUND AND attempt_row.state = 'CANCELED'
         AND target_checkout_session_id IS NOT NULL
         AND attempt_row.provider_checkout_session_id = target_checkout_session_id
         AND target_event_id ~ '^evt_[A-Za-z0-9_]+$'
         AND target_payload_hash ~ '^[0-9a-f]{64}$' THEN
        IF target_payment_intent_id ~ '^pi_[A-Za-z0-9_]+$'
           AND target_amount_minor = attempt_row.amount_minor
           AND lower(target_currency) = lower(attempt_row.currency)
           AND (attempt_row.provider_payment_id IS NULL OR attempt_row.provider_payment_id = target_payment_intent_id)
           AND NOT EXISTS (SELECT 1 FROM public.payment_attempt other
             WHERE other.provider_payment_id = target_payment_intent_id AND other.id <> attempt_row.id) THEN
          UPDATE public.payment_attempt SET provider_payment_id = target_payment_intent_id, updated_at = clock_timestamp()
            WHERE id = attempt_row.id AND provider_payment_id IS NULL;
        END IF;
        INSERT INTO public.provider_event(id, provider, provider_event_id, event_type, provider_object_id,
          related_payment_id, state, payload_hash, payment_attempt_id, stripe_event_created_at)
        VALUES (gen_random_uuid()::text, 'STRIPE', target_event_id, target_event_type, target_object_id,
          target_payment_intent_id, 'RECONCILIATION_REQUIRED', target_payload_hash, attempt_row.id, target_event_created_at)
        ON CONFLICT (provider, provider_event_id) DO NOTHING;
        GET DIAGNOSTICS inserted = ROW_COUNT;
        IF inserted = 0 THEN
          SELECT * INTO event_row FROM public.provider_event
            WHERE provider = 'STRIPE' AND provider_event_id = target_event_id FOR UPDATE;
          IF event_row.payload_hash <> target_payload_hash OR event_row.event_type <> target_event_type THEN
            UPDATE public.provider_event SET state = 'RECONCILIATION_REQUIRED'
              WHERE provider = 'STRIPE' AND provider_event_id = target_event_id;
            RETURN 'RECONCILIATION_REQUIRED';
          END IF;
          RETURN CASE WHEN event_row.state = 'RECONCILIATION_REQUIRED' THEN 'RECONCILIATION_REQUIRED' ELSE 'DUPLICATE' END;
        END IF;
        INSERT INTO public.audit_event(id, organization_id, actor_user_id, action, target_type, target_id, reason_code, metadata)
        VALUES (gen_random_uuid()::text, attempt_row.organization_id, NULL,
          'CANCELED_WALLET_TOPUP_PAID_EVENT', 'PAYMENT_ATTEMPT', attempt_row.id,
          'LATE_VERIFIED_SUCCESS_REQUIRES_FINANCE_REVIEW', jsonb_build_object(
            'eventId', target_event_id, 'eventType', target_event_type,
            'checkoutSessionMatches', true, 'walletCreditApplied', false));
        RETURN 'RECONCILIATION_REQUIRED';
      END IF;
    END IF;
  END IF;

  RETURN public.gphkm_process_stripe_event_before_customer_topup_recovery(
    target_event_id, target_event_type, target_payload_hash, target_object_id,
    target_attempt_id, target_checkout_session_id, target_payment_intent_id,
    target_amount_minor, target_currency, target_payment_status, target_event_created_at,
    target_dispute_status, target_dispute_id);
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_process_stripe_event(text,text,text,text,text,text,text,numeric,text,text,timestamptz,text,text)
  FROM PUBLIC, gphkm_runtime;
GRANT EXECUTE ON FUNCTION public.gphkm_process_stripe_event(text,text,text,text,text,text,text,numeric,text,text,timestamptz,text,text)
  TO gphkm_webhook;
