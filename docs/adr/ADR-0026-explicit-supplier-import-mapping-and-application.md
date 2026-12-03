# ADR-0026: Row-specific supplier import review and application

**Status:** Accepted
**Date:** 2026-10-31

## Context

Supplier inventory arrives in public Google Sheets and CSV/XLSX files with inconsistent headers, category names, and listing details. Supplier categories are not the GPHKM catalog taxonomy. A row can also be incomplete, ambiguous, or missing a staff-approved retail price. Browser-only price inputs disappear on refresh and cannot serve as reliable input to a later single-row or whole-batch apply command.

## Decision

- Keep each source category label unchanged in the private staged source values. Staff selects one or more GPHKM categories on each row; supplier-level and batch-level category mappings are not used.
- Store a proposed USD retail price in cents on the staged row when staff saves corrections. Apply commands read this persisted value on the server.
- Check each row's normalized website against current marketplace and supplier inventory, show matching listing and supplier details, and recheck for new conflicts during application. Apply compares the reviewed row version and, for an existing listing update, its reviewed listing revision. Catalog URL changes and import conflict checks share transaction locks for the affected domains. A same-supplier exact match may be revised after review; a different-supplier conflict requires a reasoned separate-offer decision or rejection.
- Allow a staff member to create one ready, priced row as a draft; select ready, priced rows on the visible page; create all ready, categorized, priced drafts across the batch while leaving unresolved rows staged; or choose a stricter all-remaining action that requires every pending row to be ready and priced. Keep the single-row action visible while explaining what review or price is still needed.
- Batch apply uses bounded 50-row transactions and checks reviewed row versions and website conflicts. When a row changes or a new conflict appears, retain committed drafts, stop the run, and leave unresolved rows staged for review.
- Imported listings are always created as unpublished drafts. Imports never set supplier source cost, change live status, or publish a listing. Source-cost imports remain excluded pending O-04.
- “Ready” describes draft creation, not publication. Unanswered topic permissions may remain on a draft, but publication remains server-blocked until all policy flags are explicit. The import review shows a publication checklist for these flags and buyer-copy URLs hidden by the default supplier URL policy; publish errors return safe field-specific staff guidance.
- New import staging and draft creation require an active supplier, checked while holding a share lock. Previously assigned listings retain their current supplier and live-state behavior; this decision does not define how supplier deactivation affects existing live offers.
- Google Sheets link refresh is public/readable only and uses fixed Google endpoints. Private Drive sheets must be exported as CSV/XLSX and uploaded; no Drive OAuth, arbitrary URL fetching, or cell URL fetching is added.
- Duplicate-review rationale is bounded, normalized, and recorded in the append-only audit event as well as the mutable staged row. Keep contact and customer details out of that rationale.

## Consequences

Staff review makes the source-to-platform taxonomy decision visible and independent for every row. Proposed prices survive pagination and refresh, while listing creation remains server-validated and auditable. Website ownership conflicts remain visible before and during application. Staff can import only currently eligible rows without first resolving every other row; the strict all-remaining option remains available. Both batch paths report partial progress when a row changes or conflict appears, and neither can publish listings.
