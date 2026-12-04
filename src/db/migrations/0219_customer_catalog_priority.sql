ALTER TABLE public.marketplace_listing
  ADD COLUMN customer_priority_pinned boolean NOT NULL DEFAULT false;

CREATE INDEX marketplace_listing_customer_priority_idx
  ON public.marketplace_listing (customer_priority_pinned DESC, retail_price_cents ASC, id ASC)
  WHERE status = 'LIVE';
