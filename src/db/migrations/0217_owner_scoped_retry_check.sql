-- Keep the restricted customer runtime role out of private Finance
-- reconciliation rows while checking whether the Owner may retry the
-- original idempotent request for a recent sessionless Stripe attempt.
CREATE FUNCTION public.gphkm_customer_can_retry_stripe_topup(target_attempt_id text) RETURNS boolean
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
      AND a.state IN ('CREATED', 'PENDING') AND a.provider_checkout_session_id IS NULL
      AND a.actor_user_id = actor_id
      AND a.checkout_session_create_started_at > clock_timestamp() - interval '23 hours'
      AND NOT EXISTS (SELECT 1 FROM public.provider_event e WHERE e.payment_attempt_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM public.stripe_reconciliation_case c
        WHERE c.payment_attempt_id = a.id AND c.state = 'OPEN')
  );
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_customer_can_retry_stripe_topup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_customer_can_retry_stripe_topup(text) TO gphkm_runtime;
