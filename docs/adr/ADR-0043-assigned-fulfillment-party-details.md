# ADR-0043: Assignment-scoped customer and source details on fulfillment

- **Status:** Accepted
- **Date:** 2026-12-01
- **Decision owners:** Product, Engineering, Security

## Context

Staff fulfillment needs to identify which customer placed an order and distinguish a platform listing from a supplier-sourced listing. Supplier identity and contacts are internal. Existing order and finance tables use separate RLS policies, and the order's source supplier is distinct from its current fulfillment contact.

## Options considered

- Join protected order and finance tables directly from the application query. This risks widening table access or relying on current mutable listing records.
- Add a narrow database projection bound to the current staff identity and item assignment. This keeps financial fields and unrelated customer data out of the result.

## Decision

Use an audited, item-scoped database projection for the active assigned Admin or an active Super Admin. Return only the ordering user's name/email, the immutable order-time commercial-source label and supplier assignment, and—when supplier-sourced—the source supplier's current name and primary contact. Render platform-owned orders as `Platform Listed`. Keep the current fulfillment contact separately labeled and derived from the current fulfillment route. Finance and unassigned Admins receive no rows.

## Consequences

- Fulfillment pages can identify the customer and source supplier without opening the customer directory or Finance permission boundary.
- The projection is SECURITY DEFINER with a fixed search path and repeats active-role and exact-item assignment checks. Application access remains checked, and the existing fulfillment-content audit records the read.
- Source costs, billing profile, wallet/payment details, sibling item data, and customer identity in supplier handoff packets remain excluded.
- No data migration is needed; the projection reads the immutable order-time source classification and supplier ID already stored for each item. Supplier name and contact are read from the current supplier profile, avoiding a duplicate snapshot of contact data.

## Revisit trigger

Revisit if staff customer identity permissions or the internal supplier handoff scope changes.
