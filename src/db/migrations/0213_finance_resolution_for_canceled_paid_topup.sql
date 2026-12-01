-- Retain the exact Stripe Checkout Session identity for Finance's provider
-- fact refresh. The PaymentIntent alone cannot establish the canceled attempt.
DROP FUNCTION public.gphkm_get_stripe_review_attempt(text);
CREATE FUNCTION public.gphkm_get_stripe_review_attempt(target_attempt_id text)
RETURNS TABLE(payment_attempt_id text, provider_payment_id text, checkout_session_id text,
  amount_minor numeric, currency text, state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE actor_id text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF actor_id IS NULL OR NOT public.gphkm_is_active_staff(actor_id, 'FINANCE')
     OR target_attempt_id IS NULL OR target_attempt_id !~ '^[0-9a-f-]{36}$' THEN
    RAISE EXCEPTION 'Stripe provider review unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT a.id, a.provider_payment_id, a.provider_checkout_session_id, a.amount_minor, a.currency, a.state
    FROM public.payment_attempt a
    WHERE a.id = target_attempt_id AND a.provider = 'STRIPE' AND a.provider_payment_id IS NOT NULL
      AND (a.state IN ('DISPUTED','REVERSED') OR EXISTS (
        SELECT 1 FROM public.provider_event e WHERE e.payment_attempt_id = a.id
          AND (e.state = 'RECONCILIATION_REQUIRED' OR e.event_type = 'charge.refunded')));
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_get_stripe_review_attempt(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_get_stripe_review_attempt(text) TO gphkm_runtime;

CREATE TABLE public.stripe_canceled_topup_decision (
  id text PRIMARY KEY,
  payment_attempt_id text NOT NULL REFERENCES public.payment_attempt(id),
  provider_event_id text NOT NULL,
  snapshot_id text NOT NULL UNIQUE REFERENCES public.stripe_finance_snapshot(id),
  actor_user_id text NOT NULL REFERENCES public.auth_user(id),
  evidence_reference text NOT NULL CHECK (length(btrim(evidence_reference)) BETWEEN 3 AND 200),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_attempt_id, provider_event_id)
);
ALTER TABLE public.stripe_canceled_topup_decision ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stripe_canceled_topup_decision FROM PUBLIC, gphkm_runtime;
CREATE TRIGGER stripe_canceled_topup_decision_immutable
  BEFORE UPDATE OR DELETE ON public.stripe_canceled_topup_decision
  FOR EACH ROW EXECUTE FUNCTION public.gphkm_reject_finance_reconciliation_mutation();

CREATE FUNCTION public.gphkm_resolve_canceled_paid_topup(
  target_attempt_id text,
  target_snapshot_id text,
  target_evidence_reference text,
  target_reason text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public SET TimeZone = 'UTC' AS $$
DECLARE
  actor_id text := nullif(current_setting('app.user_id', true), '');
  org_id text;
  attempt_row public.payment_attempt%ROWTYPE;
  case_row public.stripe_reconciliation_case%ROWTYPE;
  snapshot_row public.stripe_finance_snapshot%ROWTYPE;
  event_row public.provider_event%ROWTYPE;
  policy_row public.access_policy%ROWTYPE;
  prior public.stripe_canceled_topup_decision%ROWTYPE;
  ledger_id text := gen_random_uuid()::text;
  decision_id text := gen_random_uuid()::text;
  settle_time timestamptz;
  grant_start timestamptz;
  grant_end timestamptz;
  latest_expiry timestamptz;
  has_active_unrestricted boolean;
BEGIN
  IF actor_id IS NULL OR NOT public.gphkm_is_active_staff(actor_id, 'FINANCE')
     OR target_attempt_id IS NULL OR target_attempt_id !~ '^[0-9a-f-]{36}$'
     OR target_snapshot_id IS NULL OR target_snapshot_id !~ '^[0-9a-f-]{36}$'
     OR target_evidence_reference IS NULL OR length(btrim(target_evidence_reference)) NOT BETWEEN 3 AND 200
     OR target_evidence_reference ~ '[[:cntrl:]]'
     OR target_reason IS NULL OR length(btrim(target_reason)) NOT BETWEEN 10 AND 1000
     OR target_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Canceled top-up resolution unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT d.* INTO prior FROM public.stripe_canceled_topup_decision d WHERE d.snapshot_id = target_snapshot_id;
  IF FOUND THEN
    IF prior.payment_attempt_id <> target_attempt_id OR prior.actor_user_id <> actor_id
       OR prior.evidence_reference <> btrim(target_evidence_reference) OR prior.reason <> btrim(target_reason) THEN
      RAISE EXCEPTION 'This Stripe snapshot already has a different Finance decision' USING ERRCODE = '23505';
    END IF;
    RETURN prior.payment_attempt_id;
  END IF;

  SELECT organization_id INTO org_id FROM public.payment_attempt
    WHERE id = target_attempt_id AND provider = 'STRIPE';
  IF org_id IS NULL THEN RAISE EXCEPTION 'Canceled top-up is unavailable' USING ERRCODE = '23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gphkm:wallet-risk:' || org_id, 0));
  SELECT d.* INTO prior FROM public.stripe_canceled_topup_decision d WHERE d.snapshot_id = target_snapshot_id;
  IF FOUND THEN
    IF prior.payment_attempt_id <> target_attempt_id OR prior.actor_user_id <> actor_id
       OR prior.evidence_reference <> btrim(target_evidence_reference) OR prior.reason <> btrim(target_reason) THEN
      RAISE EXCEPTION 'This Stripe snapshot already has a different Finance decision' USING ERRCODE = '23505';
    END IF;
    RETURN prior.payment_attempt_id;
  END IF;
  SELECT * INTO attempt_row FROM public.payment_attempt
    WHERE id = target_attempt_id AND provider = 'STRIPE' FOR UPDATE;
  SELECT * INTO case_row FROM public.stripe_reconciliation_case
    WHERE payment_attempt_id = target_attempt_id AND state = 'OPEN' FOR UPDATE;
  SELECT * INTO snapshot_row FROM public.stripe_finance_snapshot
    WHERE id = target_snapshot_id AND payment_attempt_id = target_attempt_id FOR SHARE;
  IF attempt_row.id IS NULL OR attempt_row.state <> 'CANCELED' OR attempt_row.provider_payment_id IS NULL
     OR attempt_row.provider_checkout_session_id IS NULL OR case_row.id IS NULL OR snapshot_row.id IS NULL
     OR snapshot_row.complete IS NOT TRUE
     OR snapshot_row.facts->>'detailComplete' IS DISTINCT FROM 'true'
     OR snapshot_row.facts->>'paginationComplete' IS DISTINCT FROM 'true'
     OR snapshot_row.facts->>'snapshotTruncated' IS DISTINCT FROM 'false'
     OR snapshot_row.facts->>'providerPaymentId' IS DISTINCT FROM attempt_row.provider_payment_id
     OR snapshot_row.facts->>'checkoutSessionId' IS DISTINCT FROM attempt_row.provider_checkout_session_id
     OR snapshot_row.facts->>'checkoutSessionStatus' IS DISTINCT FROM 'complete'
     OR snapshot_row.facts->>'checkoutSessionPaymentStatus' IS DISTINCT FROM 'paid'
     OR snapshot_row.facts->>'amountMinor' IS DISTINCT FROM attempt_row.amount_minor::text
     OR snapshot_row.facts->>'amountReceivedMinor' IS DISTINCT FROM attempt_row.amount_minor::text
     OR lower(snapshot_row.facts->>'currency') IS DISTINCT FROM lower(attempt_row.currency)
     OR snapshot_row.facts->>'paymentStatus' IS DISTINCT FROM 'succeeded'
     OR snapshot_row.facts->>'providerMode' NOT IN ('test','live')
     OR snapshot_row.facts->>'checkoutSessionMode' IS DISTINCT FROM snapshot_row.facts->>'providerMode'
     OR (snapshot_row.facts->>'refreshedAt')::timestamptz < now() - interval '15 minutes'
     OR (snapshot_row.facts->>'refreshedAt')::timestamptz > now() + interval '1 minute'
     OR EXISTS (SELECT 1 FROM public.stripe_finance_snapshot newer WHERE newer.payment_attempt_id = target_attempt_id
       AND (newer.created_at, newer.id) > (snapshot_row.created_at, snapshot_row.id)) THEN
    RAISE EXCEPTION 'A complete current Stripe Checkout and PaymentIntent snapshot is required' USING ERRCODE = '23514';
  END IF;

  SELECT e.* INTO event_row FROM public.provider_event e
    WHERE e.payment_attempt_id = target_attempt_id AND e.provider = 'STRIPE'
      AND e.event_type IN ('checkout.session.completed','checkout.session.async_payment_succeeded')
      AND e.state = 'RECONCILIATION_REQUIRED'
      AND e.provider_object_id = attempt_row.provider_checkout_session_id
      AND e.related_payment_id = attempt_row.provider_payment_id
    ORDER BY e.received_at DESC, e.id DESC LIMIT 1 FOR UPDATE;
  IF event_row.id IS NULL OR event_row.stripe_event_created_at IS NULL
     OR event_row.stripe_event_created_at > now() + interval '1 minute'
     OR (SELECT count(*) FROM public.provider_event unresolved
       WHERE unresolved.payment_attempt_id = target_attempt_id AND unresolved.state = 'RECONCILIATION_REQUIRED'
         AND NOT (unresolved.provider_event_id = event_row.provider_event_id
           AND unresolved.event_type IN ('checkout.session.completed','checkout.session.async_payment_succeeded')
           AND unresolved.provider_object_id = attempt_row.provider_checkout_session_id
           AND unresolved.related_payment_id = attempt_row.provider_payment_id)) > 0
     OR EXISTS (SELECT 1 FROM public.stripe_reconciliation_decision d WHERE d.snapshot_id = target_snapshot_id)
     OR (snapshot_row.facts->>'pendingRefundCount')::integer <> 0
     OR (snapshot_row.facts->>'openDisputeCount')::integer <> 0
     OR (snapshot_row.facts->>'refundedSucceededMinor')::numeric <> 0
     OR (snapshot_row.facts->>'disputeBalanceNetMinor')::numeric <> 0
     OR jsonb_array_length(snapshot_row.facts->'refunds') <> 0
     OR jsonb_array_length(snapshot_row.facts->'disputes') <> 0
     OR snapshot_row.facts->'chargeBalanceTransaction' IS NULL
     OR snapshot_row.facts->'chargeBalanceTransaction' = 'null'::jsonb
     OR snapshot_row.facts->'chargeBalanceTransaction'->>'status' IS DISTINCT FROM 'available'
     OR snapshot_row.facts->'chargeBalanceTransaction'->>'currency' IS DISTINCT FROM lower(attempt_row.currency)
     OR (snapshot_row.facts->'chargeBalanceTransaction'->>'amountMinor')::numeric <> attempt_row.amount_minor THEN
    RAISE EXCEPTION 'Canceled top-up still has conflicting, incomplete, refunded, or disputed provider facts' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT 1 FROM public.wallet_ledger_entry l WHERE l.organization_id = attempt_row.organization_id
       AND l.operation = 'STRIPE_TOP_UP' AND l.idempotency_key = attempt_row.id) THEN
    RAISE EXCEPTION 'Canceled top-up already has a wallet credit; review the ledger' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO policy_row FROM public.access_policy WHERE id = 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access policy unavailable' USING ERRCODE = '23514'; END IF;
  PERFORM 1 FROM public.wallet_account WHERE organization_id = attempt_row.organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Wallet unavailable' USING ERRCODE = '23514'; END IF;

  settle_time := least(event_row.stripe_event_created_at, now());
  INSERT INTO public.wallet_ledger_entry(id, organization_id, actor_user_id, kind, delta_minor,
    currency, operation, idempotency_key, related_type, related_id, reason_code)
  VALUES (ledger_id, attempt_row.organization_id, attempt_row.actor_user_id, 'TOP_UP', attempt_row.amount_minor,
    'USD', 'STRIPE_TOP_UP', attempt_row.id, 'PAYMENT_ATTEMPT', attempt_row.id, 'STRIPE_SETTLED_AFTER_FINANCE_REVIEW');
  UPDATE public.payment_attempt SET state = 'SETTLED', settled_at = settle_time, updated_at = now()
    WHERE id = attempt_row.id;

  IF attempt_row.amount_minor >= policy_row.minimum_minor THEN
    SELECT max(ends_at) INTO latest_expiry FROM public.access_grant
      WHERE organization_id = attempt_row.organization_id AND ends_at IS NOT NULL;
    SELECT EXISTS (SELECT 1 FROM public.access_grant WHERE organization_id = attempt_row.organization_id
      AND duration = 'UNRESTRICTED' AND state = 'ACTIVE' AND starts_at <= settle_time) INTO has_active_unrestricted;
    IF policy_row.duration = 'UNRESTRICTED' THEN
      grant_start := settle_time;
      grant_end := NULL;
    ELSE
      grant_start := CASE WHEN has_active_unrestricted OR latest_expiry IS NULL OR latest_expiry < settle_time
        THEN settle_time ELSE latest_expiry END;
      grant_end := grant_start + CASE policy_row.duration WHEN 'SIX_MONTHS' THEN interval '6 months' ELSE interval '12 months' END;
    END IF;
    INSERT INTO public.access_grant(id, organization_id, ledger_entry_id, policy_version, duration,
      state, starts_at, ends_at, suspension_reason)
    VALUES (gen_random_uuid()::text, attempt_row.organization_id, ledger_id, policy_row.version,
      policy_row.duration, 'ACTIVE', grant_start, grant_end, NULL);
  END IF;

  UPDATE public.provider_event SET state = 'PROCESSED', processed_at = now()
    WHERE payment_attempt_id = attempt_row.id AND provider = 'STRIPE'
      AND event_type IN ('checkout.session.completed','checkout.session.async_payment_succeeded')
      AND provider_object_id = attempt_row.provider_checkout_session_id
      AND related_payment_id = attempt_row.provider_payment_id AND state = 'RECONCILIATION_REQUIRED';
  INSERT INTO public.stripe_canceled_topup_decision(id, payment_attempt_id, provider_event_id, snapshot_id,
    actor_user_id, evidence_reference, reason)
  VALUES (decision_id, attempt_row.id, event_row.provider_event_id, snapshot_row.id, actor_id,
    btrim(target_evidence_reference), btrim(target_reason));
  UPDATE public.stripe_reconciliation_case SET state = 'RESOLVED', resolved_at = now(), updated_at = now()
    WHERE id = case_row.id;
  INSERT INTO public.audit_event(id, organization_id, actor_user_id, action, target_type, target_id, reason_code, metadata)
  VALUES (gen_random_uuid()::text, attempt_row.organization_id, actor_id, 'CANCELED_WALLET_TOPUP_PAID_RESOLVED',
    'PAYMENT_ATTEMPT', attempt_row.id, 'FINANCE_VERIFIED_CURRENT_STRIPE_PAYMENT', jsonb_build_object(
      'providerEventId', event_row.provider_event_id, 'snapshotId', snapshot_row.id,
      'amountMinor', attempt_row.amount_minor::text, 'currency', attempt_row.currency,
      'evidenceReference', btrim(target_evidence_reference), 'reason', btrim(target_reason),
      'ledgerEntryId', ledger_id, 'settledAt', settle_time));
  RETURN attempt_row.id;
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_resolve_canceled_paid_topup(text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_resolve_canceled_paid_topup(text,text,text,text) TO gphkm_runtime;
