-- A Super Admin may close a pre-existing cancellation review without issuing
-- a refund when late supplier evidence is unresolved. This restores the order
-- to its prior state but does not resolve or alter the provider event.
CREATE OR REPLACE FUNCTION public.gphkm_block_unresolved_provider_event_cancellation_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor_id text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF OLD.state = 'REQUESTED'
     AND NEW.state = 'APPROVED'
     AND public.gphkm_supplier_packet_has_unresolved_provider_event(NEW.order_item_id) THEN
    RAISE EXCEPTION 'resolve the supplier provider event before approving cancellation' USING ERRCODE = '42501';
  END IF;
  IF OLD.state = 'REQUESTED'
     AND NEW.state = 'DENIED'
     AND public.gphkm_supplier_packet_has_unresolved_provider_event(NEW.order_item_id)
     AND NOT public.gphkm_is_active_staff(actor_id, 'SUPER_ADMIN') THEN
    RAISE EXCEPTION 'only a Super Admin may deny a cancellation while supplier delivery is unresolved' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.gphkm_block_unresolved_provider_event_cancellation_decision() FROM PUBLIC;
