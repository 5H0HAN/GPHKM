ALTER TABLE public.access_policy
  ADD COLUMN enabled boolean NOT NULL DEFAULT true;

-- Replace the write surface so only an active Super Admin can change the mode.
-- Disabled mode accepts no grant fields: the database retains the last saved values.
DROP FUNCTION public.gphkm_update_access_policy(numeric, text, integer, text);
CREATE FUNCTION public.gphkm_update_access_policy(
  target_minimum_minor numeric,
  target_duration text,
  target_enabled boolean,
  expected_version integer,
  change_reason text
) RETURNS TABLE(minimum_minor numeric, duration text, enabled boolean, version integer, changed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor text := nullif(current_setting('app.user_id', true), '');
  prior public.access_policy%ROWTYPE;
  saved_minimum numeric;
  saved_duration text;
BEGIN
  IF actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.staff_account staff
     WHERE staff.user_id = actor AND staff.active AND staff.role = 'SUPER_ADMIN'
  ) THEN
    RAISE EXCEPTION 'active Super Admin required' USING ERRCODE = '42501';
  END IF;
  IF target_enabled IS NULL OR expected_version IS NULL OR expected_version < 1
     OR change_reason IS NULL OR length(btrim(change_reason)) NOT BETWEEN 10 AND 500
     OR change_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid access policy change' USING ERRCODE = '22023';
  END IF;
  IF target_enabled AND (target_minimum_minor IS NULL OR target_minimum_minor <= 0
     OR target_minimum_minor <> trunc(target_minimum_minor)
     OR target_duration IS NULL OR target_duration NOT IN ('SIX_MONTHS', 'ONE_YEAR', 'UNRESTRICTED')) THEN
    RAISE EXCEPTION 'invalid access grant settings' USING ERRCODE = '22023';
  END IF;
  IF NOT target_enabled AND (target_minimum_minor IS NOT NULL OR target_duration IS NOT NULL) THEN
    RAISE EXCEPTION 'disabled access policy retains its saved grant settings' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO prior FROM public.access_policy WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'access policy unavailable' USING ERRCODE = 'P0002'; END IF;
  IF prior.version <> expected_version THEN
    RAISE EXCEPTION 'access policy version changed' USING ERRCODE = '40001';
  END IF;

  saved_minimum := CASE WHEN target_enabled THEN target_minimum_minor ELSE prior.minimum_minor END;
  saved_duration := CASE WHEN target_enabled THEN target_duration ELSE prior.duration END;
  IF prior.enabled = target_enabled AND prior.minimum_minor = saved_minimum AND prior.duration = saved_duration THEN
    RETURN QUERY SELECT prior.minimum_minor, prior.duration, prior.enabled, prior.version, false;
    RETURN;
  END IF;

  UPDATE public.access_policy
     SET minimum_minor = saved_minimum,
         duration = saved_duration,
         enabled = target_enabled,
         version = prior.version + 1,
         updated_by = actor,
         updated_at = now()
   WHERE id = 1;

  INSERT INTO public.audit_event (
    id, organization_id, actor_user_id, action, target_type, target_id,
    reason_code, metadata, created_at
  ) VALUES (
    gen_random_uuid()::text, NULL, actor, 'ACCESS_POLICY_UPDATED', 'ACCESS_POLICY', '1',
    'POLICY_CHANGED', jsonb_build_object(
      'enabledFrom', prior.enabled,
      'enabledTo', target_enabled,
      'fromState', prior.duration,
      'toState', saved_duration,
      'policyVersion', prior.version + 1,
      'minimumMinorFrom', prior.minimum_minor::text,
      'minimumMinorTo', saved_minimum::text,
      'reason', btrim(change_reason)
    ), now()
  );
  RETURN QUERY SELECT saved_minimum, saved_duration, target_enabled, prior.version + 1, true;
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_update_access_policy(numeric, text, boolean, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_update_access_policy(numeric, text, boolean, integer, text) TO gphkm_runtime;

-- Keep the existing verified-user and active-membership checks before applying
-- the bypass. Trial/grant state remains authoritative while enabled.
CREATE OR REPLACE FUNCTION public.gphkm_customer_has_marketplace_access(target_org text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor_id text := nullif(current_setting('app.user_id', true), '');
  access_policy_enabled boolean;
  current_utc timestamp without time zone := statement_timestamp() AT TIME ZONE 'UTC';
BEGIN
  IF actor_id IS NULL OR target_org IS NULL
     OR target_org <> nullif(current_setting('app.organization_id', true), '')
     OR NOT public.gphkm_is_active_org_member(target_org, actor_id) THEN
    RAISE EXCEPTION 'marketplace access unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT policy.enabled INTO access_policy_enabled FROM public.access_policy policy WHERE policy.id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'marketplace access unavailable' USING ERRCODE = '42501'; END IF;
  IF NOT access_policy_enabled THEN RETURN true; END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.access_grant grant_row
     WHERE grant_row.organization_id = target_org
       AND grant_row.state = 'ACTIVE'
       AND grant_row.starts_at <= current_utc
       AND (grant_row.ends_at IS NULL OR current_utc < grant_row.ends_at)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_customer_has_marketplace_access(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_customer_has_marketplace_access(text) TO gphkm_runtime;

-- Listing URLs remain server-projected. The bypass permits a verified active
-- organization member to see links only on live listings; anonymous users and
-- non-members remain outside the function's authorization boundary.
CREATE OR REPLACE FUNCTION public.gphkm_customer_can_read_listing_url(target_listing text, target_org text, target_user text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.marketplace_listing l
      JOIN public.marketplace_listing_sourcing s ON s.listing_id = l.id
      JOIN public.marketplace_listing_url u ON u.listing_id = l.id
      JOIN public.organization o ON o.id = target_org
      JOIN public.access_policy p ON p.id = 1
     WHERE l.id = target_listing AND l.status = 'LIVE'
       AND target_org = nullif(current_setting('app.organization_id', true), '')
       AND target_user = nullif(current_setting('app.user_id', true), '')
       AND public.gphkm_is_active_org_member(target_org, target_user)
       AND (NOT p.enabled OR o.created_at > now() - interval '15 days'
         OR EXISTS (SELECT 1 FROM public.access_grant g WHERE g.organization_id = o.id AND g.state = 'ACTIVE'
           AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now())))
       AND (NOT p.enabled OR s.url_visible_without_recharge OR EXISTS (
         SELECT 1 FROM public.access_grant g WHERE g.organization_id = o.id AND g.state = 'ACTIVE'
           AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now())))
  )
$$;
REVOKE ALL ON FUNCTION public.gphkm_customer_can_read_listing_url(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gphkm_customer_can_read_listing_url(text, text, text) TO gphkm_runtime;

-- Keep the database checkout boundary aligned with the browse decision.
CREATE OR REPLACE FUNCTION public.gphkm_finalize_order_checkout_unserialized(target_order_id text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  order_row public.customer_order%ROWTYPE;
  org_created_at timestamptz;
  item_count integer;
  unique_listing_count integer;
  item_total numeric(20,0);
  item_placement_total numeric(20,0);
  item_writing_total numeric(20,0);
  existing_ledger_id text;
  balance_value numeric(20,0);
  held_value numeric(20,0);
  inserted_ledger_id text := gen_random_uuid()::text;
BEGIN
  SELECT * INTO order_row FROM public.customer_order WHERE id = target_order_id FOR UPDATE;
  IF NOT FOUND OR order_row.organization_id <> nullif(current_setting('app.organization_id', true), '')
     OR order_row.actor_user_id <> nullif(current_setting('app.user_id', true), '')
     OR NOT public.gphkm_is_active_org_member(order_row.organization_id, order_row.actor_user_id) THEN
    RAISE EXCEPTION 'order unavailable' USING ERRCODE = '42501';
  END IF;
  IF order_row.checkout_state = 'PAID' THEN RETURN order_row.paid_ledger_entry_id; END IF;
  SELECT created_at INTO org_created_at FROM public.organization WHERE id = order_row.organization_id;
  IF NOT FOUND OR NOT (
    EXISTS (SELECT 1 FROM public.access_policy p WHERE p.id = 1 AND NOT p.enabled)
    OR org_created_at > now() - interval '15 days'
    OR EXISTS (SELECT 1 FROM public.access_grant g WHERE g.organization_id = order_row.organization_id
      AND g.state = 'ACTIVE' AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now()))
  ) THEN RAISE EXCEPTION 'marketplace access required' USING ERRCODE = '42501'; END IF;
  SELECT count(*), count(DISTINCT listing_id), coalesce(sum(placement_price_minor + writing_price_minor), 0),
         coalesce(sum(placement_price_minor), 0), coalesce(sum(writing_price_minor), 0)
    INTO item_count, unique_listing_count, item_total, item_placement_total, item_writing_total
    FROM public.customer_order_item WHERE order_id = target_order_id;
  IF item_count < 1 OR item_count > 25 OR unique_listing_count <> item_count
     OR item_total <> order_row.total_minor OR item_placement_total <> order_row.placement_total_minor
     OR item_writing_total <> order_row.writing_total_minor THEN
    RAISE EXCEPTION 'order totals or item count invalid' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.customer_order_item oi
    JOIN public.marketplace_listing l ON l.id = oi.listing_id
    WHERE oi.order_id = target_order_id AND (
      l.status <> 'LIVE'
      OR NOT EXISTS (SELECT 1 FROM public.marketplace_listing_url u WHERE u.listing_id = l.id)
      OR oi.placement_price_minor <> l.retail_price_cents
      OR oi.listing_revision <> l.revision
      OR oi.writing_selected AND (NOT l.writing_enabled OR oi.writing_price_minor <> l.writing_price_cents
        OR oi.writing_first_stage_minor <> l.writing_first_draft_cents OR oi.writing_final_stage_minor <> l.writing_final_draft_cents)
      OR NOT oi.writing_selected AND (l.writing_enabled IS NULL OR oi.writing_price_minor <> 0)
      OR NOT oi.supplier_sharing_consented OR oi.consent_notice_version <> order_row.content_sharing_notice_version
      OR oi.customer_listing_snapshot <> jsonb_build_object(
        'listingId', l.id, 'revision', l.revision, 'title', l.title, 'description', l.description,
        'countryCode', l.country_code, 'primaryLanguage', l.primary_language, 'categories', l.categories,
        'retailPriceCents', l.retail_price_cents, 'linkType', l.link_type, 'linkValidity', l.link_validity,
        'turnaroundDays', l.turnaround_days, 'allowsSportsAndGaming', l.allows_sports_and_gaming,
        'allowsPharmacy', l.allows_pharmacy, 'allowsCrypto', l.allows_crypto,
        'allowsForeignLanguage', l.allows_foreign_language, 'sponsoredContentMarking', l.sponsored_content_marking,
        'writingEnabled', l.writing_enabled, 'writingPriceCents', l.writing_price_cents,
        'writingTurnaroundDays', l.writing_turnaround_days, 'writingFirstDraftCents', l.writing_first_draft_cents,
        'writingFinalDraftCents', l.writing_final_draft_cents, 'buyerRequirements', l.buyer_requirements
      )
    )
  ) THEN RAISE EXCEPTION 'listing is unavailable or order snapshot is invalid' USING ERRCODE = '23514'; END IF;

  INSERT INTO public.order_item_financial(order_item_id, commercial_source, supplier_id, fulfillment_supplier_id, source_cost_minor, writing_direct_cost_minor)
  SELECT oi.id, s.commercial_source, s.supplier_id, s.fulfillment_supplier_id, c.source_cost_cents, NULL
    FROM public.customer_order_item oi
    JOIN public.marketplace_listing l ON l.id = oi.listing_id AND l.status = 'LIVE'
    JOIN public.marketplace_listing_sourcing s ON s.listing_id = l.id
    LEFT JOIN public.marketplace_listing_cost c ON c.listing_id = l.id
   WHERE oi.order_id = target_order_id;
  IF (SELECT count(*) FROM public.order_item_financial f JOIN public.customer_order_item oi ON oi.id = f.order_item_id WHERE oi.order_id = target_order_id) <> item_count THEN
    RAISE EXCEPTION 'listing source unavailable' USING ERRCODE = '23514';
  END IF;

  SELECT balance_minor INTO balance_value FROM public.wallet_account
   WHERE organization_id = order_row.organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'wallet unavailable' USING ERRCODE = '23514'; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO held_value FROM public.wallet_hold
   WHERE organization_id = order_row.organization_id AND state = 'ACTIVE';
  IF balance_value - held_value < order_row.total_minor THEN
    RAISE EXCEPTION 'insufficient available wallet balance' USING ERRCODE = '23514';
  END IF;
  SELECT id INTO existing_ledger_id FROM public.wallet_ledger_entry
   WHERE organization_id = order_row.organization_id AND operation = 'ORDER_CHECKOUT:' || order_row.actor_user_id
     AND idempotency_key = order_row.idempotency_key;
  IF existing_ledger_id IS NOT NULL THEN RAISE EXCEPTION 'checkout idempotency already consumed' USING ERRCODE = '23505'; END IF;
  INSERT INTO public.wallet_ledger_entry(id, organization_id, actor_user_id, kind, delta_minor, currency,
    operation, idempotency_key, related_type, related_id, reason_code)
  VALUES (inserted_ledger_id, order_row.organization_id, order_row.actor_user_id, 'ORDER_DEBIT', -order_row.total_minor,
    'USD', 'ORDER_CHECKOUT:' || order_row.actor_user_id, order_row.idempotency_key, 'CUSTOMER_ORDER', order_row.id, 'ORDER_CHECKOUT');
  UPDATE public.customer_order SET checkout_state = 'PAID', paid_ledger_entry_id = inserted_ledger_id
   WHERE id = target_order_id;
  RETURN inserted_ledger_id;
END;
$$;

-- Metric projection uses the same server-owned browse policy while keeping the
-- independent rights-review gate for customer metric display.
CREATE OR REPLACE FUNCTION public.gphkm_latest_customer_listing_metrics(
  target_listing_ids text[], target_user_id text, target_org_id text
) RETURNS TABLE(
  listing_id text, provider text, metric_scope text, value numeric, observed_on timestamptz,
  source text, attribution_text text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF target_listing_ids IS NULL OR cardinality(target_listing_ids) > 100
     OR target_user_id IS NULL OR target_user_id <> nullif(current_setting('app.user_id', true), '')
     OR target_org_id IS NULL OR target_org_id <> nullif(current_setting('app.organization_id', true), '')
     OR NOT public.gphkm_is_active_org_member(target_org_id, target_user_id)
     OR NOT EXISTS (
       SELECT 1 FROM public.organization o WHERE o.id = target_org_id AND (
         EXISTS (SELECT 1 FROM public.access_policy p WHERE p.id = 1 AND NOT p.enabled)
         OR o.created_at > now() - interval '15 days'
         OR EXISTS (SELECT 1 FROM public.access_grant g WHERE g.organization_id = o.id AND g.state = 'ACTIVE'
           AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now()))
       )
     ) THEN
    RAISE EXCEPTION 'customer metrics unavailable' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce(current_setting('app.metric_customer_display_l05_verified', true) = 'true', false) THEN RETURN; END IF;
  RETURN QUERY
  SELECT latest.listing_id, latest.provider::text, latest.metric_scope, latest.value,
    latest.observed_on, latest.source, approval.attribution_text
  FROM (
    SELECT DISTINCT ON (m.listing_id, m.provider, m.metric_scope)
      m.id, m.listing_id, m.provider, m.metric_scope, m.value, m.status, m.observed_on, m.source,
      m.metric_target, m.requested_target, m.refreshed_at
    FROM public.listing_metric_observation m
    WHERE m.listing_id = ANY(target_listing_ids)
      AND m.metric_target IS NOT NULL AND m.requested_target IS NOT NULL
    ORDER BY m.listing_id, m.provider, m.metric_scope, m.refreshed_at DESC, m.id DESC
  ) latest
  JOIN public.marketplace_listing l ON l.id = latest.listing_id AND l.status = 'LIVE'
  JOIN public.marketplace_listing_url u ON u.listing_id = latest.listing_id
  JOIN LATERAL (
    SELECT e.decision, e.attribution_text FROM public.listing_metric_approval_event e
    WHERE e.observation_id = latest.id ORDER BY e.event_sequence DESC LIMIT 1
  ) approval ON true
  WHERE public.gphkm_metric_domain_refreshable(latest.requested_target)
    AND latest.refreshed_at >= u.updated_at
    AND latest.requested_target = lower(rtrim(regexp_replace(u.website_url, '^https://', ''), '/'))
    AND latest.status = 'AVAILABLE' AND latest.value IS NOT NULL AND approval.decision = 'APPROVED';
END;
$$;

-- Database row security must grant the same browse projection as the server
-- query, while continuing to require the active organization membership.
DROP POLICY marketplace_listing_read ON public.marketplace_listing;
CREATE POLICY marketplace_listing_read ON public.marketplace_listing FOR SELECT TO gphkm_runtime USING (
  EXISTS (SELECT 1 FROM public.staff_account s WHERE s.user_id = nullif(current_setting('app.user_id', true), '')
    AND s.active AND s.role IN ('ADMIN', 'FINANCE', 'SUPER_ADMIN'))
  OR (status = 'LIVE'
    AND nullif(current_setting('app.organization_id', true), '') IS NOT NULL
    AND public.gphkm_is_active_org_member(nullif(current_setting('app.organization_id', true), ''), nullif(current_setting('app.user_id', true), ''))
    AND EXISTS (SELECT 1 FROM public.organization o WHERE o.id = nullif(current_setting('app.organization_id', true), '')
      AND (EXISTS (SELECT 1 FROM public.access_policy p WHERE p.id = 1 AND NOT p.enabled)
        OR o.created_at > now() - interval '15 days'
        OR EXISTS (SELECT 1 FROM public.access_grant g WHERE g.organization_id = o.id AND g.state = 'ACTIVE'
          AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now())))))
);

DROP POLICY listing_metric_customer_read ON public.listing_metric_observation;
CREATE POLICY listing_metric_customer_read ON public.listing_metric_observation FOR SELECT TO gphkm_runtime USING (
  public.gphkm_metric_observation_customer_approved(id)
  AND EXISTS (SELECT 1 FROM public.marketplace_listing l WHERE l.id = listing_metric_observation.listing_id AND l.status = 'LIVE')
  AND EXISTS (SELECT 1 FROM public.organization o
    WHERE o.id = nullif(current_setting('app.organization_id', true), '')
      AND public.gphkm_is_active_org_member(o.id, nullif(current_setting('app.user_id', true), ''))
      AND (EXISTS (SELECT 1 FROM public.access_policy p WHERE p.id = 1 AND NOT p.enabled)
        OR o.created_at > now() - interval '15 days'
        OR EXISTS (SELECT 1 FROM public.access_grant g WHERE g.organization_id = o.id AND g.state = 'ACTIVE'
          AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now()))))
);

-- A top-up made during bypass still credits the wallet, but cannot silently
-- create a future access grant that becomes effective after policy re-enable.
-- FOR SHARE serializes grant creation with the Super Admin's FOR UPDATE toggle.
CREATE FUNCTION public.gphkm_skip_access_grant_while_policy_disabled() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  policy_enabled boolean;
BEGIN
  SELECT enabled INTO policy_enabled FROM public.access_policy WHERE id = 1 FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'access policy unavailable' USING ERRCODE = '23514'; END IF;
  IF NOT policy_enabled THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gphkm_skip_access_grant_while_policy_disabled() FROM PUBLIC;
CREATE TRIGGER access_grant_require_enabled_policy
  BEFORE INSERT ON public.access_grant
  FOR EACH ROW EXECUTE FUNCTION public.gphkm_skip_access_grant_while_policy_disabled();
