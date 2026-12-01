-- Canceled paid-top-up settlement must use the latest Finance refresh even
-- when a newer refresh has started but has not saved (or could not save) facts.
-- The resolver already locks the payment_attempt row; refresh creation locks
-- the same row, so this trigger serializes the freshness check with refreshes.
CREATE FUNCTION public.gphkm_canceled_topup_decision_require_latest_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  snapshot_refresh_id text;
  latest_refresh_id text;
BEGIN
  SELECT facts->>'refreshId' INTO snapshot_refresh_id
    FROM public.stripe_finance_snapshot
    WHERE id = NEW.snapshot_id AND payment_attempt_id = NEW.payment_attempt_id;
  SELECT id INTO latest_refresh_id FROM public.stripe_finance_refresh
    WHERE payment_attempt_id = NEW.payment_attempt_id
    ORDER BY started_at DESC, id DESC LIMIT 1;
  IF snapshot_refresh_id IS NULL OR snapshot_refresh_id IS DISTINCT FROM latest_refresh_id THEN
    RAISE EXCEPTION 'Use the latest Stripe provider refresh for canceled top-up resolution' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_canceled_topup_decision_require_latest_refresh() FROM PUBLIC;
CREATE TRIGGER stripe_canceled_topup_decision_require_latest_refresh
  BEFORE INSERT ON public.stripe_canceled_topup_decision
  FOR EACH ROW EXECUTE FUNCTION public.gphkm_canceled_topup_decision_require_latest_refresh();
