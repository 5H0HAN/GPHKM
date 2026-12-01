import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";

function localUrl(value: string | undefined, role: string) {
  if (!value) throw new Error("Wallet top-up recovery check needs local database URLs from .env");
  const url = new URL(value);
  if (!(url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
      || !["postgres:", "postgresql:"].includes(url.protocol)
      || decodeURIComponent(url.username) !== role || url.pathname !== "/gphkm"
      || url.search !== "" || url.hash !== "") {
    throw new Error("Wallet top-up recovery check is restricted to the local GPHKM database and expected role");
  }
  return url;
}

const migrationUrl = localUrl(process.env.MIGRATION_DATABASE_URL, "gphkm_migration");
const runtimeUrl = localUrl(process.env.DATABASE_URL, "gphkm_runtime");
const webhookUrl = localUrl(process.env.STRIPE_WEBHOOK_DATABASE_URL, "gphkm_webhook");
const databaseName = `gphkm_topup_recovery_${process.pid}_${randomUUID().slice(0, 8)}`;
const databaseIdentifier = `"${databaseName}"`;
const isolatedMigrationUrl = new URL(migrationUrl);
const isolatedRuntimeUrl = new URL(runtimeUrl);
const isolatedWebhookUrl = new URL(webhookUrl);
isolatedMigrationUrl.pathname = `/${databaseName}`;
isolatedRuntimeUrl.pathname = `/${databaseName}`;
isolatedWebhookUrl.pathname = `/${databaseName}`;
const administrator = new Client({ connectionString: migrationUrl.href, connectionTimeoutMillis: 5000 });
const setup = new Client({ connectionString: isolatedMigrationUrl.href, connectionTimeoutMillis: 5000 });
const runtime = new Client({ connectionString: isolatedRuntimeUrl.href, connectionTimeoutMillis: 5000 });
const runtimeB = new Client({ connectionString: isolatedRuntimeUrl.href, connectionTimeoutMillis: 5000 });
const webhook = new Client({ connectionString: isolatedWebhookUrl.href, connectionTimeoutMillis: 5000 });
let created = false;

async function expectDenied(work: () => Promise<unknown>, expectedCode = "42501") {
  let error: unknown;
  try { await work(); } catch (caught) { error = caught; }
  assert.ok(error, "unauthorized or mismatched cancellation must fail");
  assert.equal(typeof error === "object" && error !== null && "code" in error ? error.code : null, expectedCode);
}

async function cancelAs(client: Client, actorId: string, organizationId: string, attemptId: string, sessionId: string) {
  await client.query("begin");
  try {
    await client.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [actorId, organizationId]);
    const { rows } = await client.query<{ state: string }>("select public.gphkm_cancel_customer_stripe_topup($1, $2) as state", [attemptId, sessionId]);
    await client.query("commit");
    return rows[0]?.state;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

async function processAsWebhook(input: { eventId: string; eventType: string; attemptId: string; sessionId: string; paymentIntentId: string }) {
  await webhook.query("begin");
  try {
    await webhook.query("select set_config('app.stripe_webhook_verified', 'true', true)");
    const { rows } = await webhook.query<{ result: string }>(
      `select public.gphkm_process_stripe_event($1, $2, $3, $4, $5, $4, $6, 5000, 'usd', 'paid',
        clock_timestamp(), null, null) as result`,
      [input.eventId, input.eventType, "a".repeat(64), input.sessionId, input.attemptId, input.paymentIntentId],
    );
    await webhook.query(
      "select public.gphkm_attach_stripe_event_facts($1, $2, 5000, 'usd', 'paid')",
      [input.eventId, "a".repeat(64)],
    );
    await webhook.query("commit");
    return rows[0]?.result;
  } catch (error) {
    await webhook.query("rollback").catch(() => undefined);
    throw error;
  }
}

try {
  await administrator.connect();
  const duplicate = await administrator.query("select exists(select 1 from pg_database where datname = $1) as exists", [databaseName]);
  assert.equal(duplicate.rows[0]?.exists, false);
  await administrator.query(`create database ${databaseIdentifier} owner gphkm_migration template template0`);
  created = true;

  const migrationPool = new Pool({ connectionString: isolatedMigrationUrl.href, connectionTimeoutMillis: 5000, max: 1 });
  try { await migrate(drizzle(migrationPool), { migrationsFolder: "./src/db/migrations" }); }
  finally { await migrationPool.end(); }
  await Promise.all([setup.connect(), runtime.connect(), runtimeB.connect(), webhook.connect()]);

  const ownerId = randomUUID();
  const otherOwnerId = randomUUID();
  const memberId = randomUUID();
  const financeId = randomUUID();
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const listingId = randomUUID();
  const attemptId = randomUUID();
  const otherAttemptId = randomUUID();
  const sessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  const otherSessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  const hash = "a".repeat(64);
  await setup.query("begin");
  await setup.query(
    `insert into auth_user (id, name, email, email_verified) values
       ($1, 'Top-up recovery owner', $2, true), ($3, 'Other organization owner', $4, true),
       ($5, 'Top-up recovery member', $6, true), ($7, 'Top-up recovery Finance', $8, true)` ,
    [ownerId, `${ownerId}@topup-recovery.invalid`, otherOwnerId, `${otherOwnerId}@topup-recovery.invalid`,
      memberId, `${memberId}@topup-recovery.invalid`, financeId, `${financeId}@topup-recovery.invalid`],
  );
  await setup.query("insert into staff_account (user_id, role, active) values ($1, 'FINANCE', true)", [financeId]);
  await setup.query("insert into organization (id, name, created_by) values ($1, 'Top-up recovery fixture', $2), ($3, 'Other fixture', $4)",
    [organizationId, ownerId, otherOrganizationId, otherOwnerId]);
  await setup.query("update organization set created_at = now() - interval '16 days' where id = $1", [otherOrganizationId]);
  await setup.query("insert into organization_member (id, organization_id, user_id, role, active) values ($1, $2, $3, 'OWNER', true), ($4, $2, $5, 'MEMBER', true)",
    [randomUUID(), organizationId, ownerId, randomUUID(), memberId]);
  await setup.query("insert into organization_member (id, organization_id, user_id, role, active) values ($1, $2, $3, 'OWNER', true), ($4, $2, $5, 'MEMBER', true)",
    [randomUUID(), otherOrganizationId, otherOwnerId, randomUUID(), memberId]);
  await setup.query("insert into wallet_account (organization_id, currency) values ($1, 'USD'), ($2, 'USD')", [organizationId, otherOrganizationId]);
  await setup.query(
    `insert into marketplace_listing (id, title, description, country_code, primary_language, categories,
       retail_price_cents, link_type, link_validity, turnaround_days, allows_sports_and_gaming,
       allows_pharmacy, allows_crypto, allows_foreign_language, sponsored_content_marking)
     values ($1, 'Policy bypass fixture', 'Synthetic listing', 'US', 'English', ARRAY['General'],
       1000, 'DOFOLLOW', 'PERMANENT', 30, false, false, false, false, true)`, [listingId],
  );
  await setup.query(
    "insert into marketplace_listing_sourcing (listing_id, commercial_source, url_visible_without_recharge, created_by_user_id) values ($1, 'PLATFORM_OWNED', false, $2)",
    [listingId, financeId],
  );
  await setup.query("insert into marketplace_listing_url (listing_id, website_url) values ($1, 'https://policy-bypass-fixture.invalid')", [listingId]);
  await setup.query("update marketplace_listing set status = 'LIVE' where id = $1", [listingId]);
  await setup.query(
    `insert into payment_attempt (id, organization_id, actor_user_id, provider, state, amount_minor, currency,
       idempotency_key, request_hash, provider_checkout_session_id)
     values ($1, $2, $3, 'STRIPE', 'PENDING', 5000, 'USD', $4, $5, $6),
            ($7, $8, $9, 'STRIPE', 'PENDING', 5000, 'USD', $10, $5, $11)`,
    [attemptId, organizationId, ownerId, `topup-${attemptId}`, hash, sessionId,
      otherAttemptId, otherOrganizationId, otherOwnerId, `topup-${otherAttemptId}`, otherSessionId],
  );
  await setup.query("commit");

  await runtime.query("begin");
  await runtime.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [otherOwnerId, otherOrganizationId]);
  const enforcedAccess = await runtime.query<{ active: boolean }>(
    "select public.gphkm_customer_has_marketplace_access($1) as active", [otherOrganizationId],
  );
  assert.equal(enforcedAccess.rows[0]?.active, false, "enforced policy denies a member with no trial or grant");
  assert.equal((await runtime.query("select id from marketplace_listing where id = $1", [listingId])).rowCount, 0,
    "RLS hides live listings after the trial ends while policy is enabled");
  assert.equal((await runtime.query("select website_url from marketplace_listing_url where listing_id = $1", [listingId])).rowCount, 0,
    "RLS hides concealed listing URLs while policy is enabled");
  await runtime.query("commit");

  await setup.query("update access_policy set enabled = false where id = 1");
  await runtime.query("begin");
  await runtime.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [otherOwnerId, otherOrganizationId]);
  const bypassAccess = await runtime.query<{ active: boolean }>(
    "select public.gphkm_customer_has_marketplace_access($1) as active", [otherOrganizationId],
  );
  assert.equal(bypassAccess.rows[0]?.active, true, "disabled policy allows active members to browse without a trial or grant");
  assert.equal((await runtime.query("select id from marketplace_listing where id = $1", [listingId])).rowCount, 1,
    "RLS exposes the live listing during bypass");
  assert.equal((await runtime.query("select website_url from marketplace_listing_url where listing_id = $1", [listingId])).rowCount, 1,
    "RLS exposes listing URLs during bypass even when the listing URL flag is false");
  const mismatchedUrl = await runtime.query<{ allowed: boolean }>(
    "select public.gphkm_customer_can_read_listing_url($1, $2, $3) as allowed", [listingId, otherOrganizationId, ownerId],
  );
  assert.equal(mismatchedUrl.rows[0]?.allowed, false, "bypass still prevents projecting a URL for a different authenticated actor");
  await runtime.query("commit");
  await setup.query("update access_policy set enabled = true where id = 1");

  await runtime.query("begin");
  await runtime.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [otherOwnerId, otherOrganizationId]);
  assert.equal((await runtime.query("select id from marketplace_listing where id = $1", [listingId])).rowCount, 0,
    "re-enabling policy restores the catalog gate for an expired trial without grants");
  await runtime.query("commit");

  await expectDenied(() => cancelAs(runtime, memberId, otherOrganizationId, otherAttemptId, otherSessionId));
  await expectDenied(() => cancelAs(runtime, ownerId, otherOrganizationId, otherAttemptId, otherSessionId));
  await expectDenied(() => cancelAs(runtime, otherOwnerId, otherOrganizationId, otherAttemptId, sessionId), "23514");
  const cancelRace = await Promise.all([
    cancelAs(runtime, otherOwnerId, otherOrganizationId, otherAttemptId, otherSessionId),
    cancelAs(runtimeB, otherOwnerId, otherOrganizationId, otherAttemptId, otherSessionId),
  ]);
  assert.deepEqual(cancelRace, ["CANCELED", "CANCELED"], "parallel cancellation requests share one canonical outcome");
  const cancelAuditCount = await setup.query(
    "select count(*) from audit_event where organization_id = $1 and action = 'CUSTOMER_WALLET_TOPUP_CANCELED' and target_id = $2",
    [otherOrganizationId, otherAttemptId],
  );
  assert.equal(Number(cancelAuditCount.rows[0]?.count), 1, "parallel cancellation writes one audit event");

  const missingSessionAttemptId = randomUUID();
  await setup.query(
    `insert into payment_attempt (id, organization_id, actor_user_id, provider, state, amount_minor, currency,
       idempotency_key, request_hash, checkout_session_create_started_at)
     values ($1, $2, $3, 'STRIPE', 'CREATED', 5000, 'USD', $4, $5, clock_timestamp())`,
    [missingSessionAttemptId, otherOrganizationId, otherOwnerId, `topup-${missingSessionAttemptId}`, hash],
  );
  await runtime.query("begin");
  await runtime.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [otherOwnerId, otherOrganizationId]);
  const privateCaseRead = await runtime.query<{ allowed: boolean }>(
    "select has_table_privilege(current_user, 'public.stripe_reconciliation_case', 'select') as allowed",
  );
  assert.equal(privateCaseRead.rows[0]?.allowed, false, "the customer runtime role must not read private Stripe reconciliation cases");
  const missingSessionRetry = await runtime.query<{ allowed: boolean }>(
    "select public.gphkm_customer_can_retry_stripe_topup($1::text) as allowed", [missingSessionAttemptId],
  );
  assert.equal(missingSessionRetry.rows[0]?.allowed, true,
    "an Owner can retry the same recent sessionless request without table access to Finance reconciliation cases");
  const missingSessionRecovery = await runtime.query<{ allowed: boolean }>(
    "select public.gphkm_customer_can_recover_stripe_topup($1) as allowed", [missingSessionAttemptId],
  );
  assert.equal(missingSessionRecovery.rows[0]?.allowed, false, "a sessionless attempt cannot be resumed or canceled by the customer");
  await assert.rejects(() => runtime.query(
    "select public.gphkm_create_stripe_topup_attempt($1, 5000, $2, $3)",
    [randomUUID(), `new-topup-${randomUUID()}`, hash],
  ), (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "23505");
  await runtime.query("rollback");
  await setup.query("update payment_attempt set state = 'FAILED' where id = $1", [missingSessionAttemptId]);

  const raceAttemptId = randomUUID();
  const raceSessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  const racePaymentIntentId = `pi_${randomUUID().replaceAll("-", "")}`;
  const raceEventId = `evt_${randomUUID().replaceAll("-", "")}`;
  await setup.query(
    `insert into payment_attempt (id, organization_id, actor_user_id, provider, state, amount_minor, currency,
       idempotency_key, request_hash, provider_checkout_session_id)
     values ($1, $2, $3, 'STRIPE', 'PENDING', 5000, 'USD', $4, $5, $6)`,
    [raceAttemptId, otherOrganizationId, otherOwnerId, `topup-${raceAttemptId}`, hash, raceSessionId],
  );
  const cancelWebhookRace = await Promise.allSettled([
    cancelAs(runtime, otherOwnerId, otherOrganizationId, raceAttemptId, raceSessionId),
    processAsWebhook({ eventId: raceEventId, eventType: "checkout.session.completed", attemptId: raceAttemptId,
      sessionId: raceSessionId, paymentIntentId: racePaymentIntentId }),
  ]);
  assert.equal(cancelWebhookRace[1]?.status, "fulfilled", "the paid webhook wins or records a reconciliation event");
  const raceResult = await setup.query(
    `select a.state as attempt_state, e.state as event_state,
       (select count(*) from wallet_ledger_entry l where l.organization_id = a.organization_id
         and l.operation = 'STRIPE_TOP_UP' and l.idempotency_key = a.id) as credits
       from payment_attempt a join provider_event e on e.payment_attempt_id = a.id
      where a.id = $1 and e.provider_event_id = $2`, [raceAttemptId, raceEventId],
  );
  if (raceResult.rows[0]?.attempt_state === "SETTLED") {
    assert.equal(cancelWebhookRace[0]?.status, "rejected", "cancellation cannot override a webhook that settled first");
    assert.equal(cancelWebhookRace[0]?.status === "rejected" && typeof cancelWebhookRace[0].reason === "object"
      && cancelWebhookRace[0].reason !== null && "code" in cancelWebhookRace[0].reason
      ? cancelWebhookRace[0].reason.code : null, "23514", "settled attempts are rejected by the database cancellation guard");
    assert.equal(raceResult.rows[0]?.event_state, "PROCESSED");
    assert.equal(Number(raceResult.rows[0]?.credits), 1);
  } else {
    assert.equal(cancelWebhookRace[0]?.status, "fulfilled", "cancellation may win before the paid webhook");
    assert.equal(cancelWebhookRace[0]?.status === "fulfilled" ? cancelWebhookRace[0].value : null,
      "CANCELED", "a successful race cancellation must return the canonical canceled result");
    assert.equal(raceResult.rows[0]?.attempt_state, "CANCELED");
    assert.equal(raceResult.rows[0]?.event_state, "RECONCILIATION_REQUIRED");
    assert.equal(Number(raceResult.rows[0]?.credits), 0);
  }

  await expectDenied(() => runtime.query("select public.gphkm_process_stripe_event('evt_runtime_denied', 'checkout.session.completed', $1, $2, $3, $2, $4, 5000, 'usd', 'paid', clock_timestamp(), null, null)",
    [hash, sessionId, attemptId, `pi_${randomUUID().replaceAll("-", "")}`]));
  assert.equal(await cancelAs(runtime, ownerId, organizationId, attemptId, sessionId), "CANCELED");

  const lateEventId = `evt_${randomUUID().replaceAll("-", "")}`;
  const paymentIntentId = `pi_${randomUUID().replaceAll("-", "")}`;
  assert.equal(await processAsWebhook({ eventId: lateEventId, eventType: "checkout.session.completed", attemptId, sessionId, paymentIntentId }),
    "RECONCILIATION_REQUIRED", "the restricted webhook role records paid-after-cancel for Finance review");
  const evidence = await setup.query(
    `select a.state as attempt_state, e.state as event_state,
       exists(select 1 from stripe_reconciliation_case c where c.payment_attempt_id = a.id and c.state = 'OPEN') as has_open_case,
       (select count(*) from wallet_ledger_entry l where l.organization_id = a.organization_id and l.operation = 'STRIPE_TOP_UP') as credits
       from payment_attempt a join provider_event e on e.payment_attempt_id = a.id
      where a.id = $1 and e.provider_event_id = $2`, [attemptId, lateEventId],
  );
  assert.equal(evidence.rows[0]?.attempt_state, "CANCELED");
  assert.equal(evidence.rows[0]?.event_state, "RECONCILIATION_REQUIRED");
  assert.equal(evidence.rows[0]?.has_open_case, true);
  assert.equal(Number(evidence.rows[0]?.credits), 0, "late paid webhooks do not silently credit a canceled attempt");
  assert.equal(await cancelAs(runtime, ownerId, organizationId, attemptId, sessionId), "REVIEW",
    "a repeated cancellation reports newly arrived provider evidence as under review");
  await runtime.query("begin");
  await runtime.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [ownerId, organizationId]);
  const customerReview = await runtime.query<{ review_open: boolean }>(
    "select public.gphkm_customer_stripe_topup_review_open($1) as review_open", [attemptId],
  );
  await runtime.query("commit");
  assert.equal(customerReview.rows[0]?.review_open, true, "customer projection must distinguish cancellation from an open paid-event review");

  const disputedSnapshotId = randomUUID();
  const disputedRefreshId = randomUUID();
  const snapshotFacts = {
    providerPaymentId: paymentIntentId,
    checkoutSessionId: sessionId,
    checkoutSessionStatus: "complete",
    checkoutSessionPaymentStatus: "paid",
    checkoutSessionMode: "test",
    providerMode: "test",
    amountMinor: "5000",
    amountReceivedMinor: "5000",
    currency: "usd",
    paymentStatus: "succeeded",
    chargeId: `ch_${randomUUID().replaceAll("-", "")}`,
    chargeBalanceTransaction: { id: `txn_${randomUUID().replaceAll("-", "")}`, amountMinor: "5000", feeMinor: "175", netMinor: "4825", currency: "usd", type: "charge", status: "available" },
    refreshedAt: "",
    snapshotTruncated: false,
    paginationComplete: true,
    detailComplete: true,
    refundedSucceededMinor: "0",
    pendingRefundCount: 0,
    openDisputeCount: 0,
    disputeBalanceNetMinor: "0",
    refunds: [],
    disputes: [],
  };
  const disputedFacts = {
    ...snapshotFacts,
    disputeBalanceNetMinor: "-5000",
    disputes: [{ id: `dp_${randomUUID().replaceAll("-", "")}`, status: "lost", amountMinor: "5000", balanceTransactions: [] }],
  };
  await setup.query("insert into stripe_finance_refresh (id, payment_attempt_id, actor_user_id) values ($1, $2, $3)",
    [disputedRefreshId, attemptId, financeId]);
  snapshotFacts.refreshedAt = new Date(Date.now() + 1000).toISOString();
  disputedFacts.refreshedAt = snapshotFacts.refreshedAt;
  await setup.query("insert into stripe_finance_snapshot (id, payment_attempt_id, actor_user_id, facts, payload_hash, complete) values ($1, $2, $3, $4::jsonb, $5, true)",
    [disputedSnapshotId, attemptId, financeId, JSON.stringify({ ...disputedFacts, refreshId: disputedRefreshId }), hash]);

  async function resolveAsFinance(client: Client, currentSnapshotId: string) {
    await client.query("begin");
    try {
      await client.query("select set_config('app.user_id', $1, true)", [financeId]);
      const { rows } = await client.query<{ attempt_id: string }>(
        "select public.gphkm_resolve_canceled_paid_topup($1, $2, $3, $4) as attempt_id",
        [attemptId, currentSnapshotId, "stripe-case-42", "Verified current paid Checkout Session and PaymentIntent"],
      );
      await client.query("commit");
      return rows[0]?.attempt_id;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  }
  await assert.rejects(() => resolveAsFinance(runtime, disputedSnapshotId), (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "23514");
  const afterRejectedDispute = await setup.query("select state from payment_attempt where id = $1", [attemptId]);
  assert.equal(afterRejectedDispute.rows[0]?.state, "CANCELED", "a lost dispute must never create a top-up credit");

  const snapshotId = randomUUID();
  const refreshId = randomUUID();
  await setup.query("insert into stripe_finance_refresh (id, payment_attempt_id, actor_user_id) values ($1, $2, $3)",
    [refreshId, attemptId, financeId]);
  snapshotFacts.refreshedAt = new Date(Date.now() + 1000).toISOString();
  await setup.query("insert into stripe_finance_snapshot (id, payment_attempt_id, actor_user_id, facts, payload_hash, complete) values ($1, $2, $3, $4::jsonb, $5, true)",
    [snapshotId, attemptId, financeId, JSON.stringify({ ...snapshotFacts, refreshId }), hash]);
  const newerRefreshId = randomUUID();
  await setup.query("insert into stripe_finance_refresh (id, payment_attempt_id, actor_user_id, started_at) values ($1, $2, $3, clock_timestamp() + interval '2 seconds')",
    [newerRefreshId, attemptId, financeId]);
  await assert.rejects(() => resolveAsFinance(runtime, snapshotId), (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "23514");
  const missingTimestampSnapshotId = randomUUID();
  await setup.query("insert into stripe_finance_snapshot (id, payment_attempt_id, actor_user_id, facts, payload_hash, complete) values ($1, $2, $3, $4::jsonb, $5, true)",
    [missingTimestampSnapshotId, attemptId, financeId, JSON.stringify({ ...snapshotFacts, refreshId: newerRefreshId, refreshedAt: null }), hash]);
  await assert.rejects(() => resolveAsFinance(runtime, missingTimestampSnapshotId), (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "23514");
  const latestSnapshotId = randomUUID();
  snapshotFacts.refreshedAt = new Date(Date.now() + 3000).toISOString();
  await setup.query("insert into stripe_finance_snapshot (id, payment_attempt_id, actor_user_id, facts, payload_hash, complete) values ($1, $2, $3, $4::jsonb, $5, true)",
    [latestSnapshotId, attemptId, financeId, JSON.stringify({ ...snapshotFacts, refreshId: newerRefreshId }), hash]);
  assert.deepEqual(await Promise.all([
    resolveAsFinance(runtime, latestSnapshotId),
    resolveAsFinance(runtimeB, latestSnapshotId),
  ]), [attemptId, attemptId], "concurrent Finance replay is idempotent under the wallet-risk lock");
  assert.equal(await resolveAsFinance(runtime, latestSnapshotId), attemptId, "same Finance decision replays idempotently");
  const settled = await setup.query(
    `select a.state as attempt_state, e.state as event_state,
       (select count(*) from wallet_ledger_entry l where l.organization_id = a.organization_id
         and l.operation = 'STRIPE_TOP_UP' and l.idempotency_key = a.id) as credits,
       (select count(*) from access_grant g where g.ledger_entry_id = (
         select l.id from wallet_ledger_entry l where l.organization_id = a.organization_id
           and l.operation = 'STRIPE_TOP_UP' and l.idempotency_key = a.id)) as grants,
       (select state from stripe_reconciliation_case where payment_attempt_id = a.id) as case_state
       from payment_attempt a join provider_event e on e.payment_attempt_id = a.id
      where a.id = $1 and e.provider_event_id = $2`, [attemptId, lateEventId],
  );
  assert.equal(settled.rows[0]?.attempt_state, "SETTLED");
  assert.equal(settled.rows[0]?.event_state, "PROCESSED");
  assert.equal(Number(settled.rows[0]?.credits), 1, "Finance resolution posts exactly one canonical wallet credit");
  assert.equal(Number(settled.rows[0]?.grants), 1, "Finance resolution creates one qualifying access grant");
  assert.equal(settled.rows[0]?.case_state, "RESOLVED");

  const bypassAttemptId = randomUUID();
  const bypassSessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  const bypassEventId = `evt_${randomUUID().replaceAll("-", "")}`;
  const bypassPaymentIntentId = `pi_${randomUUID().replaceAll("-", "")}`;
  await setup.query(
    `insert into payment_attempt (id, organization_id, actor_user_id, provider, state, amount_minor, currency,
       idempotency_key, request_hash, provider_checkout_session_id)
     values ($1, $2, $3, 'STRIPE', 'PENDING', 5000, 'USD', $4, $5, $6)`,
    [bypassAttemptId, organizationId, ownerId, `topup-${bypassAttemptId}`, hash, bypassSessionId],
  );
  await setup.query("update access_policy set enabled = false where id = 1");
  assert.equal(await processAsWebhook({ eventId: bypassEventId, eventType: "checkout.session.completed", attemptId: bypassAttemptId,
    sessionId: bypassSessionId, paymentIntentId: bypassPaymentIntentId }), "PROCESSED",
    "a verified top-up still settles while browsing enforcement is disabled");
  await setup.query("update access_policy set enabled = true where id = 1");
  const bypassSettlement = await setup.query(
    `select a.state as attempt_state,
       (select count(*) from wallet_ledger_entry l where l.organization_id = a.organization_id
         and l.operation = 'STRIPE_TOP_UP' and l.idempotency_key = a.id) as credits,
       (select count(*) from access_grant g where g.ledger_entry_id = (
         select l.id from wallet_ledger_entry l where l.organization_id = a.organization_id
           and l.operation = 'STRIPE_TOP_UP' and l.idempotency_key = a.id)) as grants
       from payment_attempt a where a.id = $1`, [bypassAttemptId],
  );
  assert.equal(bypassSettlement.rows[0]?.attempt_state, "SETTLED");
  assert.equal(Number(bypassSettlement.rows[0]?.credits), 1, "bypass-period top-up still credits the wallet exactly once");
  assert.equal(Number(bypassSettlement.rows[0]?.grants), 0, "re-enabling does not activate a latent grant from a bypass-period top-up");

  await runtime.query("begin");
  await runtime.query("select set_config('app.user_id', $1, true), set_config('app.organization_id', $2, true)", [ownerId, organizationId]);
  const reviewClosed = await runtime.query<{ review_open: boolean }>(
    "select public.gphkm_customer_stripe_topup_review_open($1) as review_open", [attemptId],
  );
  await runtime.query("commit");
  assert.equal(reviewClosed.rows[0]?.review_open, false, "resolved Finance review no longer masks the canonical settled state");

  console.log("Local wallet top-up recovery checks passed.");
} finally {
  await Promise.allSettled([runtime.end(), runtimeB.end(), webhook.end(), setup.end()]);
  if (created) await administrator.query(`drop database ${databaseIdentifier} with (force)`);
  await administrator.end();
}
