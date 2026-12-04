# ADR-0047: Customer catalog rows, bounded pagination, and private priority pins

## Status

Accepted

## Context

The customer marketplace needs a faster-scanning row layout, a selectable card alternative, predictable pagination, and an internal way to prioritize live offers. The interface also needs listing details on hover, keyboard focus, and touch without disclosing protected URLs, supplier identity, or internal source data.

## Decision

- Default the customer marketplace to rows and keep the existing card layout selectable.
- Allow only 20, 50, or 100 rows per page, validate page/sort/layout inputs on the server, and preserve filters and display choices in navigation links.
- Sort only by customer-visible offer fields. Keep pinned live listings before unpinned listings regardless of the selected sort, then apply the selected ordering with listing ID as a stable final key.
- Allow Admin and Super Admin to pin or unpin through the catalog permission boundary and record the action in the append-only audit log. Finance cannot change customer listing priority.
- Keep the pin state and any pin label out of customer projections. The ordering is the only customer-visible effect.
- Reveal the detail panel on hover and focus, with a button that opens it for touch users. Include only the existing customer-safe offer fields and approved metric observations.
- Do not synthesize traffic history. Display a trend chart only after a customer-safe time series and the required rights/display approvals exist.

## Consequences

- Listing priority changes do not change listing terms, revisions, cart snapshots, or checkout prices.
- Sorting and pagination continue to run after server authorization and use bounded page sizes.
- The current data model supplies current approved scalar metrics, not customer-visible traffic history. Trend charts remain unavailable until a reviewed provider history path is implemented.
- The row layout must remain responsive without requiring horizontal scrolling; cards remain available as an alternative.
