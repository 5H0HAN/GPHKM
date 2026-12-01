-- Customer owners can see canceled top-ups that still have unresolved provider
-- evidence, without exposing internal reconciliation details or provider data.
CREATE FUNCTION public.gphkm_customer_stripe_topup_review_open(target_attempt_id text) RETURNS boolean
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
  RETURN EXISTS (SELECT 1 FROM public.payment_attempt a
    WHERE a.id = target_attempt_id AND a.organization_id = org_id AND a.provider = 'STRIPE'
      AND (EXISTS (SELECT 1 FROM public.stripe_reconciliation_case c
          WHERE c.payment_attempt_id = a.id AND c.state = 'OPEN')
        OR EXISTS (SELECT 1 FROM public.provider_event e
          WHERE e.payment_attempt_id = a.id AND e.state = 'RECONCILIATION_REQUIRED')));
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_customer_stripe_topup_review_open(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_customer_stripe_topup_review_open(text) TO gphkm_runtime;
