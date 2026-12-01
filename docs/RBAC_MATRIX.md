# Authorization and RBAC Matrix

**Status:** Approved v1 authority baseline

## 1. Authority model

GPHKM has two separate authority domains:

- Customer membership grants access to one organization.
- Staff role grants access to internal catalog, fulfillment, finance, support, and reporting actions.

Customer and staff authority domains are mutually exclusive per auth principal: any staff-account record prevents customer organization membership, and any customer organization membership prevents staff provisioning. A customer role never implies staff access. A staff account's selected organization never grants customer access. Resolve current authority on every sensitive read and command. PostgreSQL RLS enforces tenant isolation as defense in depth; explicit application authorization and response allowlists remain required.

Verified customer signup creates an organization and its first Owner. A user may hold memberships in multiple organizations and must select an active organization context. Joining another organization requires an email invitation accepted by the same verified email. Invitations expire after seven days and default to Member. Owners may promote Members to co-Owners; the last Owner cannot leave or be removed before transferring ownership.

Organization closure is Owner-requested and Admin/Super Admin-managed through Support. Finance cannot manage closure. Database finalization requires zero wallet balance and no active/unpaid orders, open Stripe reconciliation cases, unresolved payment attempts, or unresolved Support cases. V1 has no legal override path pending L-09 review. Closure does not create a voluntary cash-out.

## 2. Customer roles

| Capability | Organization Owner | Organization Member |
|---|---:|---:|
| View/edit own profile, security, sessions, and preferences | Yes | Yes |
| Browse catalog during trial or active paid grant | Yes | Yes |
| See a listing URL marked public while browsing is allowed | Yes | Yes |
| See hidden listing URLs with active organization access | Yes | Yes |
| View own orders and item progress | Yes | Yes |
| View all organization orders | Yes | No |
| View all organization Support cases, including standalone cases | Yes | No |
| View/reply to cases opened by the Member or tied to the Member's orders | Yes | Yes |
| View organization wallet balance and sufficiency | Yes | Yes |
| View recharge/payment history | Yes | No |
| Fund the organization wallet | Yes | No |
| Place an order using available organization funds | Yes | Yes |
| Manage organization profile, billing, membership, and invitations | Yes | No |
| View or update organization billing profile (legal name, billing email, billing address) | Yes | No |
| View supplier/source identity, internal costs, or staff notes | No | No |
| Grant staff access | No | No |

The Owner manages shared funding and settings. A Member may spend shared wallet funds by placing an order but cannot see recharge history. Both are subject to server-side access and purchase checks.

## 3. Staff roles

The v1 staff model uses three bundles: Admin, Finance, and Super Admin. Each ordinary staff account holds exactly one of Admin or Finance. Super Admin is the only all-access role. Admin handles routine catalog, fulfillment, and support work; there is no separate Support role in v1. Do not introduce a custom role builder. Public staff signup is disabled; the first Super Admin is bootstrapped by a one-time controlled setup, and Super Admin invites subsequent staff. Staff use invitation-bound email/password plus mandatory TOTP or a one-time backup code. Staff signup verifies the invited email. Acceptance creates an inactive Admin or Finance account pending activation by a different active Super Admin. Activation requires verified email and TOTP; a second active Super Admin may reactivate a provisioned Super Admin. Audited promotion is limited to an active Admin with verified email and TOTP. The staff host provides password reset by email and audited factor reset by another Super Admin. Staff authority requires an assigned role, an active account, a verified factor, exact-session proof, and the current permission. See [ADR-0036](adr/ADR-0036-staff-authentication-mandatory-totp.md).

| Action | Admin | Finance | Super Admin |
|---|---:|---:|---:|
| Manage catalog, pricing, listing visibility, and revisions | Yes | No | Yes |
| Manage supplier inventory, contacts, and staged imports | Yes | No | Yes |
| Trigger metric refresh and review results | Yes | No | Yes |
| Record or revoke an audited customer-redistribution attestation for a current metric observation | No | No | Yes |
| View supplier costs and gross-profit reports | No by default | Yes | Yes |
| Handle routine fulfillment, supplier contact, and customer updates | Yes | No | Yes |
| View standalone Support cases with the Support permission | Yes | No | Yes, audited |
| View an order-level Support case | If assigned to at least one item in that order | No | Yes, audited |
| Search and view customer directory, customer-safe operational context, and active organization wallet balance projections (`customer.directory.read`) | Yes | No | Yes |
| Change existing customer organization roles or membership status (`customer.account.manage`) | Yes, audited | No | Yes, audited |
| Suspend or reactivate a customer account (`customer.account.manage`) | Yes, audited; suspension revokes sessions | No | Yes, audited; suspension revokes sessions |
| Generate minimum-data handoff for assigned fulfillment | Yes, audited | No | Yes, audited |
| Record actual supplier transfer event with evidence | No | Yes | Yes |
| Download supplier transfer receipt evidence | No | Yes, audited | Yes, audited |
| View wallet/provider reconciliation and dispute evidence | No | Yes | Yes |
| Refresh Stripe payout facts and record an append-only bank-statement comparison | No | Yes | Yes |
| Approve policy-based pre-handoff item cancellation/refund | Yes, assigned item only | No | Yes |
| Approve post-handoff exception refund or policy override | No | Yes, after Support case/evidence review | Yes, after Support case/evidence review |
| Change global marketplace access enforcement, minimum, and duration | No | No | Yes, audited |
| Export internal supplier/performance JSON reports | No | No | Yes |
| Manage staff permissions and activate another verified staff member | No | No | Yes, audited |
| Reset another staff member's password | No | No | No; staff use email reset |
| Promote an active Admin with verified email to Super Admin | No | No | Yes, audited |
| Read security/audit records | Scoped to own work | Finance scope | All authorized scope |
| Assign/reassign order-item fulfillment staff | Yes | No | Yes |

Super Admin has broad product access, but cannot bypass RLS, ledger invariants, required evidence, idempotency, approval rules, or audit. Super Admin actions are audited like all other privileged actions.

Database permission checks inherit Super Admin authority for Admin and Finance operations. This does not bypass active-account, staff-session, evidence, ledger, or append-only audit controls. A payout-to-bank match records Finance's statement reference and observed amount/date; the bank itself is not connected or independently verified.

## 4. Export and handoff boundary

See the detailed packet lifecycle and reconciliation contract in [Supplier Email Handoff](SUPPLIER_HANDOFF.md).

- An internal JSON export is a report/data export and is Super Admin-only.
- An Admin may create the minimum-data fulfillment handoff for an assigned order item. Record actor, time, item, recipient/contact, and fields shared. Do not include customer name, account, or billing details.
- Admin or Super Admin assigns/reassigns an order item to an active Admin; a Super Admin may also self-assign. Admin access to item content and handoff evidence requires current assignment; Super Admin access remains role-wide and audited. Assignment changes are audited.
- Assigned Admin and Super Admin may view only the ordering customer's name/email, that order item's immutable commercial-source label and source-supplier assignment, and (when supplier-sourced) the current source-supplier name/primary contact on the fulfillment detail page. The read is assignment-checked and covered by the existing fulfillment-content audit. Finance and unassigned Admins receive no fields; this does not grant directory, billing, wallet, payment, sibling-item, or handoff sharing access.
- Assigned Admin may approve a pre-handoff cancellation/refund only when it follows the disclosed item and writing-stage policy; the system computes the wallet credit. Finance/Super Admin approval is required for post-handoff exceptions, policy overrides, and manual adjustments.
- Gross-profit reports and source-cost fields require Finance or Super Admin permission.
- Internal report exports exclude customer names, briefs/content, credentials, and provider payment payloads.
- Customer roles cannot export supplier data, internal classifications, source costs, or internal reports.

## 5. Separation and audit

- Finance or Super Admin may record an actual supplier transfer event. Require a private PDF/EML receipt, evidence/reference, positive amount, transfer date, reason, actor, timestamp, scoped idempotency, and audit. Partial transfers are allowed; state is derived against confirmed actual cost.
- Do not allow any staff role to edit a wallet balance or posted ledger entry directly.
- High-risk refunds, manual corrections, and access-policy changes require reason codes and durable audit; add maker/checker approval where the financial policy requires it.
- Staff permission changes record an audit event and revoke affected sessions. A Super Admin cannot activate, promote, or deactivate their own staff account through the web console. Deactivation protects the last active Super Admin. Break-glass recovery is a separately audited migration-role command.
- Recheck permission at mutation time. Session revocation and staff suspension take effect promptly.

## 6. Data visibility

| Data | Customer Owner/Member | Admin | Finance | Super Admin |
|---|---|---|---|---|
| Customer-safe live listing fields | Allowed by entitlement | Yes | As needed | Yes |
| Shared organization cart and its unfinished placement details | Active Owner and Member: read and edit | No | No | No |
| Supplier identity and contacts | No | Yes for catalog/assigned fulfillment | No by default | Yes |
| Ordering customer name/email, order-time source/supplier assignment, and current source-supplier contact | No | Assigned fulfillment only | No | Yes, audited |
| Source rates and direct costs | No | No by default | Yes | Yes |
| Customer brief/article | Owner: all org orders; Member: own orders | Assigned fulfillment only | No by default | Only for authorized support/security need |
| Content-change requests and consent | Ordering Member only; Owner cannot consent for another Member | Assigned Admin review | No by default | Authorized access, audited |
| Supplier packet content/recipient | No | Assigned fulfillment only | No | Authorized access, audited |
| Handoff transport/reconciliation metadata | No | Assigned fulfillment only | Reconciliation metadata only | Yes, audited |
| Support case and messages | Owner: all org cases; Member: cases they opened or tied to own orders | Standalone case: Admin with Support permission. Order case: Admin assigned to any item in that order may view the conversation; content and actions for each item remain assigned-item scoped | Finance-review fields only as needed | Yes, audited |
| Wallet ledger/recharge history | Owner only | No | Yes, scoped | Yes |
| Internal supplier performance | No | Operational measures | Financial measures as assigned | Yes |
| Internal JSON export | No | No | No | Yes |
| Payment payload/credentials | No | No | Restricted evidence only | Restricted, audited |
| Organization billing profile | Owner only | No | No | No by default |
| Customer directory identity and membership projection | No | Admin/Super Admin only | No | Admin/Super Admin only |
| Shared USD wallet balance projection for active organization memberships in the directory | No | Admin/Super Admin only | No | Admin/Super Admin only |
| Wallet ledger, holds, recharge history, payment evidence, or order content from the directory | No | No | No | No |

Use field-level allowlists. Access to a row or screen does not grant every field in the underlying record.

## 7. Enforcement requirements

- Customer query and mutation scope is derived from active membership, not caller-supplied organization ID alone.
- Staff commands resolve active staff authority and exact permission at action time.
- Only Admin and Super Admin receive `customer.directory.read`; cross-organization directory reads use allowlisted database functions that repeat the active-role check. The directory includes only the current shared USD wallet balance projection for an organization where the customer has an active membership. It does not expose holds, ledger entries, recharge history, payment evidence, or order content; wallet balance reads are audited. Membership and account state changes are audited database commands. Suspension revokes customer sessions; the last active organization Owner cannot be removed or demoted.
- Apply RLS to organization-owned records using a trusted transaction-scoped tenant context and restricted runtime roles.
- Test customer/admin/finance/Super Admin boundaries, cross-organization denial, exports, and supplier handoffs under the actual runtime roles.
- Denials and sensitive reads/writes are auditable without logging private article content or provider secrets.
- Audit events are append-only for every role, including Super Admin. Corrections are new linked events; routine application roles cannot edit/delete earlier audit records.

## 8. Marketplace and policy access

Marketplace browse entitlement belongs to the organization. Owners and Members share its 15-day trial and paid grants. A public-URL flag bypasses URL concealment only while the organization is allowed to browse. Profile, settings, wallet, existing orders, and support remain reachable after access expiry.

Only Super Admin can change the audited global minimum/duration policy. The policy is versioned and applies to future grants. No manual access extension is part of v1; any future correction requires a separate approved policy and an audited command.
