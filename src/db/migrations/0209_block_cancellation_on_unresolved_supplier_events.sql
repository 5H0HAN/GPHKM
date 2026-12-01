-- Ambiguous or late provider events are evidence that must be reconciled
-- before ordinary cancellation can be requested or decided.
CREATE FUNCTION public.gphkm_supplier_packet_has_unresolved_provider_event(target_item_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.supplier_packet_item packet_item
      JOIN public.supplier_packet_attempt attempt ON attempt.packet_id = packet_item.packet_id
      JOIN public.supplier_packet_provider_event provider_event ON provider_event.attempt_id = attempt.id
     WHERE packet_item.order_item_id = target_item_id
       AND provider_event.state = 'RECONCILIATION_REQUIRED'
  )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.gphkm_supplier_packet_has_unresolved_provider_event(text) FROM PUBLIC;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.gphkm_customer_can_request_item_cancellation(target_item_id text, target_user_id text, target_org_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT public.gphkm_customer_can_read_order_item(target_item_id, target_user_id, target_org_id)
    AND EXISTS (
      SELECT 1 FROM public.customer_order_item i JOIN public.customer_order o ON o.id = i.order_id
      JOIN public.order_item_fulfillment f ON f.order_item_id = i.id
      WHERE i.id = target_item_id AND o.organization_id = target_org_id AND o.checkout_state = 'PAID'
        AND (f.state IN ('CONFIRMED','CONTENT_PREPARATION','AWAITING_CUSTOMER_APPROVAL','READY_FOR_HANDOFF','HANDOFF_PENDING') OR (f.state = 'ON_HOLD' AND f.state_before_hold IN ('CONFIRMED','CONTENT_PREPARATION','AWAITING_CUSTOMER_APPROVAL','READY_FOR_HANDOFF','HANDOFF_PENDING')
          AND EXISTS (SELECT 1 FROM public.supplier_fulfillment_outcome outcome
            JOIN public.support_case c ON c.id = outcome.support_case_id
            JOIN public.order_item_fulfillment_supplier route ON route.order_item_id = outcome.order_item_id
            WHERE outcome.order_item_id = i.id AND outcome.supplier_id = route.supplier_id
              AND c.order_id = o.id AND c.state NOT IN ('RESOLVED','CLOSED') AND c.merged_into_case_id IS NULL)))
        AND f.handed_off_at IS NULL AND f.work_started_at IS NULL
    )
    AND NOT public.gphkm_supplier_packet_has_unresolved_provider_event(target_item_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.supplier_packet_item pi JOIN public.supplier_packet_attempt a ON a.packet_id = pi.packet_id
      WHERE pi.order_item_id = target_item_id AND a.state IN ('SENDING','UNKNOWN','ACCEPTED','DELIVERED','DELIVERY_ISSUE','MANUAL_SENT')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.order_item_content_change_request r
      JOIN LATERAL (SELECT e.event_type FROM public.order_item_content_change_event e
        WHERE e.request_id = r.id ORDER BY e.created_at DESC, e.id DESC LIMIT 1) latest ON true
      WHERE r.order_item_id = target_item_id AND latest.event_type IN ('REQUESTED','APPROVED')
        AND NOT (r.target_supplier_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.order_item_equivalent_offer offer
          JOIN public.order_item_equivalent_offer_event event ON event.offer_id = offer.id
          WHERE offer.content_request_id = r.id AND event.event_type = 'DECLINED'))
    )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.gphkm_customer_can_request_item_cancellation(text,text,text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.gphkm_customer_can_request_item_cancellation(text,text,text) TO gphkm_runtime;--> statement-breakpoint

CREATE FUNCTION public.gphkm_block_unresolved_provider_event_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.state = 'CANCELLATION_REQUESTED'
     AND OLD.state IS DISTINCT FROM NEW.state
     AND public.gphkm_supplier_packet_has_unresolved_provider_event(NEW.order_item_id) THEN
    RAISE EXCEPTION 'resolve the supplier provider event before requesting or deciding cancellation' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.gphkm_block_unresolved_provider_event_cancellation() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER order_item_fulfillment_block_unresolved_provider_event_cancellation
  BEFORE UPDATE OF state ON public.order_item_fulfillment
  FOR EACH ROW EXECUTE FUNCTION public.gphkm_block_unresolved_provider_event_cancellation();--> statement-breakpoint

CREATE FUNCTION public.gphkm_block_unresolved_provider_event_cancellation_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.state = 'REQUESTED'
     AND NEW.state IN ('APPROVED','DENIED')
     AND public.gphkm_supplier_packet_has_unresolved_provider_event(NEW.order_item_id) THEN
    RAISE EXCEPTION 'resolve the supplier provider event before deciding cancellation' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.gphkm_block_unresolved_provider_event_cancellation_decision() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER order_item_cancellation_block_unresolved_provider_event_decision
  BEFORE UPDATE OF state ON public.order_item_cancellation_request
  FOR EACH ROW EXECUTE FUNCTION public.gphkm_block_unresolved_provider_event_cancellation_decision();
