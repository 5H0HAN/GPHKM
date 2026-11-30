ALTER TABLE "customer_order_item" DROP CONSTRAINT "customer_order_item_text_bounds";--> statement-breakpoint
ALTER TABLE "customer_cart_item" DROP CONSTRAINT "customer_cart_item_draft_valid";--> statement-breakpoint
DO $$
DECLARE article_constraint record;
BEGIN
  FOR article_constraint IN
    SELECT conname
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.order_item_content_version'::regclass
      AND contype = 'c'
      AND pg_catalog.pg_get_constraintdef(oid) ILIKE '%length(article_text)%20000%'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.order_item_content_version DROP CONSTRAINT %I', article_constraint.conname);
  END LOOP;
END;
$$;--> statement-breakpoint
ALTER TABLE "customer_order_item" ADD CONSTRAINT "customer_order_item_text_bounds" CHECK (length("customer_order_item"."target_url") between 1 and 2048 and length("customer_order_item"."anchor_text") between 1 and 200 and length("customer_order_item"."instructions") <= 4000 and ("customer_order_item"."article_text" is null or length("customer_order_item"."article_text") between 1 and 100000) and ("customer_order_item"."writing_brief" is null or length("customer_order_item"."writing_brief") between 1 and 4000));--> statement-breakpoint
ALTER TABLE "customer_cart_item" ADD CONSTRAINT "customer_cart_item_draft_valid" CHECK (
    jsonb_typeof("customer_cart_item"."draft") = 'object'
    and ("customer_cart_item"."draft" - array['targetUrl', 'anchorText', 'instructions', 'articleText', 'writingBrief', 'useWriting']::text[]) = '{}'::jsonb
    and jsonb_typeof("customer_cart_item"."draft"->'targetUrl') = 'string'
    and jsonb_typeof("customer_cart_item"."draft"->'anchorText') = 'string'
    and jsonb_typeof("customer_cart_item"."draft"->'instructions') = 'string'
    and jsonb_typeof("customer_cart_item"."draft"->'articleText') = 'string'
    and jsonb_typeof("customer_cart_item"."draft"->'writingBrief') = 'string'
    and jsonb_typeof("customer_cart_item"."draft"->'useWriting') = 'boolean'
    and length(coalesce("customer_cart_item"."draft"->>'targetUrl', '')) <= 2048
    and length(coalesce("customer_cart_item"."draft"->>'anchorText', '')) <= 200
    and length(coalesce("customer_cart_item"."draft"->>'instructions', '')) <= 4000
    and length(coalesce("customer_cart_item"."draft"->>'articleText', '')) <= 100000
    and length(coalesce("customer_cart_item"."draft"->>'writingBrief', '')) <= 4000
    and coalesce("customer_cart_item"."draft"->>'targetUrl', '') !~ '[[:cntrl:][:space:]]'
    and coalesce("customer_cart_item"."draft"->>'anchorText', '') !~ '[[:cntrl:]]'
    and translate(coalesce("customer_cart_item"."draft"->>'instructions', ''), E'\n\r\t', '') !~ '[[:cntrl:]]'
    and translate(coalesce("customer_cart_item"."draft"->>'articleText', ''), E'\n\r\t', '') !~ '[[:cntrl:]]'
    and translate(coalesce("customer_cart_item"."draft"->>'writingBrief', ''), E'\n\r\t', '') !~ '[[:cntrl:]]'
  );--> statement-breakpoint
DO $$
DECLARE article_constraint record;
BEGIN
  FOR article_constraint IN
    SELECT conname
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.order_item_content_change_request'::regclass
      AND contype = 'c'
      AND pg_catalog.pg_get_constraintdef(oid) ILIKE '%length(article_text)%20000%'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.order_item_content_change_request DROP CONSTRAINT %I', article_constraint.conname);
  END LOOP;
END;
$$;--> statement-breakpoint
ALTER TABLE "order_item_content_change_request" ADD CONSTRAINT "order_item_content_change_request_article_bounds" CHECK ("order_item_content_change_request"."article_text" is null or length("order_item_content_change_request"."article_text") between 1 and 100000);--> statement-breakpoint
ALTER TABLE "order_item_content_version" ADD CONSTRAINT "order_item_content_version_text_bounds" CHECK (length("order_item_content_version"."target_url") between 1 and 2048 and length("order_item_content_version"."anchor_text") between 1 and 200 and ("order_item_content_version"."article_text" is null or length("order_item_content_version"."article_text") between 1 and 100000) and length("order_item_content_version"."instructions") <= 4000);
