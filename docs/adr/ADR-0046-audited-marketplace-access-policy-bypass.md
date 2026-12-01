# ADR-0046: Audited global marketplace access-policy bypass

- Status: Accepted
- Date: 2026-12-02
- Decision makers: GPHKM project owner

## Context

Super Admin needs to temporarily make live marketplace listing URLs available to verified customers without requiring the organization trial or a settled top-up. The configurable minimum and duration must remain available for later enforcement. This changes the existing global access rule and must not rely on client-side route visibility.

## Decision

Add an `enabled` mode to the singleton `access_policy`. An active Super Admin changes the mode through the existing reason-required, optimistic-version database command; each actual change is audited. When disabled, verified customers with active organization membership can browse live listings and see their URLs, regardless of trial or grants. Authentication, organization membership, tenant scope, live-listing status, wallet sufficiency at checkout, and customer-safe projections remain enforced.

The minimum and duration are retained unchanged while disabled. Wallet top-ups continue to credit the wallet, but settlements during bypass create no access grants. Re-enabling applies the retained settings to future qualifying settlements. Existing grants, their expiry, and their suspension/revocation facts are not rewritten. The database serializes policy changes with settlement decisions.

## Consequences

The access decision remains authoritative in PostgreSQL and is applied to both catalog rows and URL projection. The Super Admin form disables minimum and duration fields in bypass mode. Integration coverage verifies mode changes, audit/version behavior, tenant and membership checks, URL visibility, and top-up behavior while bypass is active.
