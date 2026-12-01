import test from "node:test";
import assert from "node:assert/strict";
import { expireOpenWalletCheckoutSession, inspectWalletCheckoutSession } from "../src/modules/wallet/topup-recovery.ts";

const expected = {
  attemptId: "00000000-0000-4000-8000-000000000001",
  sessionId: "cs_test_wallet_recovery",
  amountMinor: "5000",
  mode: "test",
};

function session(overrides = {}) {
  return {
    id: expected.sessionId,
    mode: "payment",
    metadata: { paymentAttemptId: expected.attemptId },
    amount_total: 5000,
    currency: "usd",
    livemode: false,
    status: "open",
    payment_status: "unpaid",
    client_secret: "cs_test_wallet_recovery_secret_safe_for_fixture",
    ...overrides,
  };
}

test("only the exact open, unpaid Checkout Session is resumable", () => {
  assert.equal(inspectWalletCheckoutSession(session(), expected).status, "RESUMABLE");
  for (const overrides of [
    { id: "cs_test_other" },
    { mode: "subscription" },
    { metadata: { paymentAttemptId: "another-attempt" } },
    { amount_total: 5001 },
    { currency: "eur" },
    { livemode: true },
    { status: "open", payment_status: "paid" },
    { client_secret: null },
  ]) {
    assert.equal(inspectWalletCheckoutSession(session(overrides), expected).status, "REVIEW");
  }
});

test("completed sessions remain in processing and are never resumed or canceled", () => {
  assert.equal(inspectWalletCheckoutSession(session({ status: "complete", payment_status: "unpaid" }), expected).status, "PROCESSING");
  assert.equal(inspectWalletCheckoutSession(session({ status: "complete", payment_status: "paid" }), expected).status, "PROCESSING");
  assert.equal(inspectWalletCheckoutSession(session({ status: "expired", payment_status: "paid" }), expected).status, "PROCESSING");
});

test("an expired unpaid session is a terminal cancel result", () => {
  assert.equal(inspectWalletCheckoutSession(session({ status: "expired" }), expected).status, "EXPIRED");
  assert.equal(inspectWalletCheckoutSession(session({ status: "unknown" }), expected).status, "REVIEW");
});

test("cancel calls Stripe expire only after the exact session is verified open and unpaid", async () => {
  let calls = 0;
  const api = {
    async expire(id) { calls += 1; assert.equal(id, expected.sessionId); return session({ status: "expired" }); },
    async retrieve() { throw new Error("retrieve should not be called"); },
  };
  assert.equal((await expireOpenWalletCheckoutSession(session(), expected, api)).status, "EXPIRED");
  assert.equal(calls, 1);

  for (const [nonOpen, expectedStatus] of [
    [session({ status: "complete", payment_status: "unpaid" }), "PROCESSING"],
    [session({ status: "expired" }), "EXPIRED"],
    [session({ amount_total: 1 }), "REVIEW"],
  ]) {
    calls = 0;
    const result = await expireOpenWalletCheckoutSession(nonOpen, expected, api);
    assert.equal(result.status, expectedStatus);
    assert.equal(calls, 0);
  }
});

test("an ambiguous Stripe expiry is reconciled by retrieval and never guessed", async () => {
  const afterError = [
    [session({ status: "expired" }), "EXPIRED"],
    [session({ status: "complete", payment_status: "unpaid" }), "PROCESSING"],
    [session(), "RESUMABLE"],
  ];
  for (const [freshSession, expectedStatus] of afterError) {
    const result = await expireOpenWalletCheckoutSession(session(), expected, {
      async expire() { throw new Error("provider response was lost"); },
      async retrieve() { return freshSession; },
    });
    assert.equal(result.status, expectedStatus);
  }
  const unresolved = await expireOpenWalletCheckoutSession(session(), expected, {
    async expire() { throw new Error("provider response was lost"); },
    async retrieve() { throw new Error("provider is unavailable"); },
  });
  assert.equal(unresolved.status, "REVIEW");
});
