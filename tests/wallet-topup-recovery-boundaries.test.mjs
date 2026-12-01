import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("recovery API accepts only same-origin, bounded Owner actions and sends no-cache responses", async () => {
  const route = await source("src/app/api/customer/wallet/top-ups/recovery/route.ts");
  assert.match(route, /request\.headers\.get\("origin"\) !== expectedOrigin/);
  assert.match(route, /const MAX_BODY_BYTES = 8_192/);
  assert.match(route, /body\.action !== "resume" && body\.action !== "cancel"/);
  assert.match(route, /Cache-Control": "no-store"/);
  assert.match(route, /LegalAcceptanceRequiredError/);
  assert.doesNotMatch(route, /sessionId|clientSecret/);

  const service = await source("src/server/wallet/topups.ts");
  const recovery = service.slice(service.indexOf("export async function recoverCustomerStripeWalletTopUp"), service.indexOf("export async function processVerifiedStripeEvent"));
  assert.match(recovery, /withOrganizationContext\(headers, organizationId/);
  assert.match(recovery, /withProtectedOrganizationContext\(headers, organizationId/);
  assert.match(recovery, /if \(role !== "OWNER"\) throw new Error\("Forbidden"\)/);
  assert.match(recovery, /eq\(paymentAttempt\.organizationId, organizationId\)/);
  assert.match(recovery, /gphkm_customer_can_recover_stripe_topup/);
  assert.match(recovery, /stripe\.client\.checkout\.sessions\.retrieve|runtime\.client\.checkout\.sessions\.retrieve/);
  assert.match(recovery, /requireStripeWalletPublishableKey\(runtime\)/);
  assert.doesNotMatch(recovery, /checkout\.sessions\.create/);
});

test("database cancellation serializes and late paid success opens Finance review without a wallet credit", async () => {
  const migration = await source("src/db/migrations/0212_customer_wallet_topup_recovery.sql");
  const cancel = migration.slice(migration.indexOf("CREATE FUNCTION public.gphkm_cancel_customer_stripe_topup"), migration.indexOf("-- A verified paid Checkout event"));
  assert.match(cancel, /gphkm_is_active_org_owner\(org_id, actor_id\)/);
  assert.match(cancel, /pg_advisory_xact_lock\(hashtextextended\('gphkm:wallet-risk:' \|\| org_id, 0\)\)/);
  assert.match(cancel, /provider_checkout_session_id IS DISTINCT FROM target_checkout_session_id/);
  assert.match(cancel, /provider_payment_id IS NOT NULL/);
  assert.match(cancel, /FROM public\.provider_event/);
  assert.match(cancel, /CUSTOMER_WALLET_TOPUP_CANCELED/);
  assert.doesNotMatch(cancel, /wallet_ledger_entry|access_grant/);

  const late = migration.slice(migration.indexOf("CREATE FUNCTION public.gphkm_process_stripe_event("));
  assert.match(late, /attempt_row\.state = 'CANCELED'/);
  assert.match(late, /'RECONCILIATION_REQUIRED'/);
  assert.match(late, /CANCELED_WALLET_TOPUP_PAID_EVENT/);
  assert.match(late, /walletCreditApplied', false/);
  assert.doesNotMatch(late, /INSERT INTO public\.wallet_ledger_entry/);
  assert.doesNotMatch(late, /INSERT INTO public\.access_grant/);
  const finance = await source("src/db/migrations/0213_finance_resolution_for_canceled_paid_topup.sql");
  assert.match(finance, /jsonb_array_length\(snapshot_row\.facts->'disputes'\) <> 0/);
  assert.match(finance, /disputeBalanceNetMinor/);
  const currentRefresh = await source("src/db/migrations/0215_require_latest_refresh_for_canceled_topup.sql");
  assert.match(currentRefresh, /stripe_canceled_topup_decision_require_latest_refresh/);
  assert.match(currentRefresh, /snapshot_refresh_id IS DISTINCT FROM latest_refresh_id/);
  const raceGuards = await source("src/db/migrations/0216_close_wallet_recovery_review_races.sql");
  assert.match(raceGuards, /snapshot_refreshed_at IS NULL/);
  assert.match(raceGuards, /stripe_canceled_topup_decision_require_active_finance/);
  assert.match(raceGuards, /staff-active-admins/);
  assert.match(raceGuards, /stripe_event_created_at = e\.received_at/);
  assert.match(raceGuards, /RETURN 'REVIEW'/);
  const recoveryMigration = await source("src/db/migrations/0214_customer_wallet_topup_review_projection.sql");
  assert.match(recoveryMigration, /gphkm_customer_stripe_topup_review_open/);
});

test("customer return query is not used as payment evidence", async () => {
  const page = await source("src/app/customer/wallet/recharge/page.tsx");
  assert.doesNotMatch(page, /params\.session_id/);
  assert.match(page, /getOpenCustomerStripeTopUp/);
  const migration = await source("src/db/migrations/0212_customer_wallet_topup_recovery.sql");
  assert.match(migration, /LATE_VERIFIED_SUCCESS_REQUIRES_FINANCE_REVIEW/);
  const history = await source("src/server/wallet/read.ts");
  assert.match(history, /gphkm_customer_stripe_topup_review_open/);
  const wallet = await source("src/app/customer/wallet/page.tsx");
  assert.match(wallet, /\["CREATED", "PENDING"\]\.includes\(entry\.status\)/);
  const checkout = await source("src/app/customer/wallet/recharge/topup-checkout.tsx");
  assert.match(checkout, /canRetrySameRequest/);
  assert.match(checkout, /Retry secure checkout/);
  assert.match(checkout, /if \(!pendingTopUp \|\| pendingTopUp\.hasCheckoutSession\)/);
  assert.match(checkout, /pendingResult !== null && pendingResult\.attemptId === pendingTopUp\?\.attemptId/);
  assert.match(checkout, /can only be retried with its original browser key/);
  assert.match(checkout, /if \(!pendingTopUp \|\| pendingTopUp\.hasCheckoutSession\) \{/);
  assert.match(checkout, /TOPUP_ALREADY_IN_PROGRESS/);
  const staffPage = await source("src/app/staff/(console)/reconciliation/page.tsx");
  assert.match(staffPage, /canceledTopUpResolved\?: string/);
});

test("same-request retry eligibility does not grant customer access to Finance cases", async () => {
  const service = await source("src/server/wallet/topups.ts");
  const openAttemptRead = service.slice(service.indexOf("export async function getOpenCustomerStripeTopUp"), service.indexOf("type WalletTopUpRecoveryAction"));
  assert.match(openAttemptRead, /gphkm_customer_can_retry_stripe_topup/);
  assert.doesNotMatch(openAttemptRead, /stripe_reconciliation_case|provider_event/);

  const migration = await source("src/db/migrations/0217_owner_scoped_retry_check.sql");
  assert.match(migration, /SECURITY DEFINER SET search_path = pg_catalog, public/);
  assert.match(migration, /gphkm_is_active_org_owner\(org_id, actor_id\)/);
  assert.match(migration, /a\.actor_user_id = actor_id/);
  assert.match(migration, /a\.checkout_session_create_started_at > clock_timestamp\(\) - interval '23 hours'/);
  assert.match(migration, /stripe_reconciliation_case/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.gphkm_customer_can_retry_stripe_topup\(text\) FROM PUBLIC/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.gphkm_customer_can_retry_stripe_topup\(text\) TO gphkm_runtime/);
});
