# ADR-0045: Owner recovery for pending Stripe wallet top-ups

- Status: Accepted
- Date: 2026-12-02
- Decision owners: GPHKM product and engineering

## Context

A customer can leave a hosted Checkout Session or lose browser state while its payment attempt remains `CREATED` or `PENDING`. The organization-wide open-attempt guard correctly prevents a second charge, but there was no customer path to recover the existing session. A redirect is not proof that Stripe completed payment, and a timeout cannot establish that a Checkout Session was canceled.

## Decision

Any active Owner of the organization may resume or cancel its existing pending top-up. The server scopes the attempt to the selected organization and current Owner, retrieves the stored Checkout Session, and verifies its Session ID, payment mode, attempt metadata, exact amount, USD currency, and configured test/live mode. Resume returns the existing `client_secret` only for an open, unpaid, matching Session and after current Terms and Privacy acceptance is checked; it never creates a second Session. Cancellation remains available for a verified expired session even if new legal acceptance is pending.

Cancellation is available only after Stripe confirms the exact Session has expired. If the Session is open, the server asks Stripe to expire it outside a database transaction and retrieves again after errors or ambiguous results. A narrow database command then obtains the organization wallet-risk lock, rechecks current Owner authority, the stored Session, active attempt state, payment identity, and provider-event absence, and records cancellation with an audit event. Any unresolved state keeps the one-open-top-up guard.

A verified paid success event that arrives after cancellation is contradictory provider evidence. GPHKM links it to the attempt, opens the existing Finance reconciliation case, and does not post an automatic wallet credit. The organization remains restricted until Finance reviews current provider evidence. Finance can resolve the case only with a fresh complete snapshot for the exact Checkout Session and PaymentIntent, matching amount, mode, and currency, successful capture, available charge balance evidence, and no refunds or disputes. The audited command posts the ordinary immutable top-up credit and any qualifying grant once, then closes the case. Missing or conflicting evidence leaves the case open. Customer history labels a canceled attempt as under review while the case remains open.

Normal settlement is performed by the verified Stripe webhook path. The only exception is the dedicated Finance command above, which requires independently refreshed provider facts and an audited decision. Browser return parameters and client-provided identities never authorize settlement. The UI may share the recovery capability among active Owners because wallet funding authority is organization-scoped; the actor performing cancellation is recorded separately from the original attempt creator.

## Consequences

- Owners can recover an open checkout without creating a duplicate provider payment.
- Stripe provider calls stay outside retryable database transactions.
- Cancellation is intentionally conservative; a timeout or missing webhook does not release the attempt.
- A rare paid-after-cancel race enters Finance reconciliation and blocks wallet spending/top-ups until resolved. Finance can settle only the exact, complete, unrefunded, undisputed provider payment through an idempotent ledger command.
- The recovery route returns no-cache responses and never exposes provider Session IDs or idempotency keys to customer history.

## Verification

Pure state-machine tests cover exact-session validation, resumable/open, processing/complete, expired, mismatched provider facts, and ambiguous expiry outcomes. Database integration checks cover Owner authorization, concurrent cancellation/webhook serialization, stale and timestamp-less Finance snapshot rejection, audit recording, and the late-paid-event reconciliation path.
