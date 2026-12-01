CREATE FUNCTION public.gphkm_staff_fulfillment_party_details(target_order_item_id text)
RETURNS TABLE (
  customer_name text,
  customer_email text,
  commercial_source text,
  source_supplier_name text,
  source_supplier_contact_name text,
  source_supplier_email text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT customer.name,
         customer.email,
         financial.commercial_source,
         source_supplier.name,
         source_contact.name,
         source_contact.email
    FROM public.customer_order_item item
    JOIN public.customer_order purchase_order ON purchase_order.id = item.order_id
    JOIN public.auth_user customer ON customer.id = purchase_order.actor_user_id
    LEFT JOIN public.order_item_financial financial ON financial.order_item_id = item.id
    LEFT JOIN public.supplier source_supplier
      ON financial.commercial_source = 'SUPPLIER_SOURCED'
     AND source_supplier.id = financial.supplier_id
    LEFT JOIN public.supplier_contact source_contact
      ON source_contact.supplier_id = source_supplier.id
     AND source_contact.is_primary = true
   WHERE item.id = target_order_item_id
     AND (
       public.gphkm_is_active_staff(nullif(current_setting('app.user_id', true), ''), 'SUPER_ADMIN')
       OR (
         public.gphkm_is_active_staff(nullif(current_setting('app.user_id', true), ''), 'ADMIN')
         AND EXISTS (
           SELECT 1 FROM public.order_item_fulfillment fulfillment
            WHERE fulfillment.order_item_id = item.id
              AND fulfillment.assigned_admin_id = nullif(current_setting('app.user_id', true), '')
         )
       )
     )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.gphkm_staff_fulfillment_party_details(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.gphkm_staff_fulfillment_party_details(text) TO gphkm_runtime;
