import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import Stripe from "stripe";
import { db } from "@/db";
import { getStripeWebhookDb } from "@/db/stripe-webhook";
import { paymentAttempt } from "@/db/schema";
import { parseUsdMinorUnits } from "@/modules/wallet/usd-amount";
import { expireOpenWalletCheckoutSession, inspectWalletCheckoutSession } from "@/modules/wallet/topup-recovery";
import { requireVerifiedCustomer, withOrganizationContext, withProtectedOrganizationContext } from "@/server/identity/customer-context";
import { requireStaffAccess } from "@/server/auth/staff";
import { getStripeRuntime, getStripeWebhookSecret, isDefinitiveCheckoutSessionCreateFailure, requireStripeWalletPublishableKey, stripeWalletReturnUrl } from "@/server/payments/stripe";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createStripeWalletTopUp(
  headers: Headers,
  organizationId: string,
  amountText: string,
  idempotencyKey: string,
) {
  const stripe = getStripeRuntime();
  if (!stripe) throw new Error("Stripe checkout is not configured");
  const publishableKey = requireStripeWalletPublishableKey(stripe);
  if (!UUID.test(idempotencyKey)) throw new Error("Invalid idempotency key");
  const amountMinor = parseUsdMinorUnits(amountText);
  const actor = await requireVerifiedCustomer(headers);
  const requestHash = createHash("sha256").update(`USD:${amountMinor}`).digest("hex");
  const attemptId = randomUUID();

  const attempt = await withProtectedOrganizationContext(headers, organizationId, async (tx, role) => {
    if (role !== "OWNER") throw new Error("Only an organization Owner can fund the wallet");
    await tx.execute(sql`select public.gphkm_create_stripe_topup_attempt(
      ${attemptId}, ${amountMinor.toString()}, ${idempotencyKey}, ${requestHash})`);
    const [row] = await tx.select().from(paymentAttempt).where(and(
      eq(paymentAttempt.organizationId, organizationId),
      eq(paymentAttempt.actorUserId, actor.userId),
      eq(paymentAttempt.idempotencyKey, idempotencyKey),
    )).limit(1);
    if (!row || !["CREATED", "PENDING"].includes(row.state)) throw new Error("This funding attempt requires reconciliation");
    if (row.amountMinor !== amountMinor.toString()) throw new Error("Funding idempotency conflict");
    return row;
  });

  let session: Stripe.Checkout.Session;
  if (attempt.providerCheckoutSessionId) {
    session = await stripe.client.checkout.sessions.retrieve(attempt.providerCheckoutSessionId);
  } else {
    const { rows } = await withOrganizationContext(headers, organizationId, (tx) =>
      tx.execute(sql`select public.gphkm_begin_stripe_checkout_session_create(${attempt.id}) as may_create`));
    if ((rows[0] as { may_create?: boolean } | undefined)?.may_create !== true) {
      throw new Error("Stripe checkout outcome requires reconciliation before another session can be created");
    }
    const suffix = attempt.id.replaceAll("-", "").slice(0, 8).split("")
      .map((character) => String.fromCharCode(97 + Number.parseInt(character, 16))).join("");
    try {
      session = await stripe.client.checkout.sessions.create({
        integration_identifier: `gphkm-wallet-${suffix}`,
        ui_mode: "elements",
        mode: "payment",
        return_url: stripeWalletReturnUrl(attempt.organizationId),
        line_items: [{
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: Number(amountMinor),
            product_data: { name: "GPHKM wallet top-up" },
          },
        }],
        metadata: { paymentAttemptId: attempt.id },
        payment_intent_data: { metadata: { paymentAttemptId: attempt.id } },
      }, { idempotencyKey: `gphkm-topup-${attempt.id}` });
    } catch (error) {
      if (!isDefinitiveCheckoutSessionCreateFailure(error)) {
        throw new Error("Stripe session outcome is unclear; retry the same request");
      }
      try {
        await withOrganizationContext(headers, organizationId, async (tx) => {
          await tx.execute(sql`select public.gphkm_fail_stripe_topup_attempt(${attempt.id})`);
        });
      } catch {
        throw new Error("Stripe session outcome is unclear; retry the same request");
      }
      throw new Error("Stripe checkout is temporarily unavailable");
    }
    await withOrganizationContext(headers, organizationId, async (tx) => {
      await tx.execute(sql`select public.gphkm_attach_stripe_checkout_session(${attempt.id}, ${session.id})`);
    });
  }
  if (!session.client_secret) throw new Error("Stripe checkout requires reconciliation");
  return {
    paymentAttemptId: attempt.id,
    checkoutSessionClientSecret: session.client_secret,
    amountMinor: amountMinor.toString(),
    currency: "USD" as const,
    publishableKey,
  };
}

export async function getOpenCustomerStripeTopUp(headers: Headers, organizationId: string) {
  return withOrganizationContext(headers, organizationId, async (tx, role) => {
    if (role !== "OWNER") throw new Error("Forbidden");
    const [row] = await tx.select({
      id: paymentAttempt.id,
      amountMinor: paymentAttempt.amountMinor,
      currency: paymentAttempt.currency,
      state: paymentAttempt.state,
      createdAt: paymentAttempt.createdAt,
      hasCheckoutSession: paymentAttempt.providerCheckoutSessionId,
      canRetrySameRequest: sql<boolean>`case when ${paymentAttempt.state} in ('CREATED', 'PENDING')
        and ${paymentAttempt.providerCheckoutSessionId} is null
        and ${paymentAttempt.actorUserId} = current_setting('app.user_id', true)
        and ${paymentAttempt.checkoutSessionCreateStartedAt} > clock_timestamp() - interval '23 hours'
        and not exists (select 1 from public.provider_event e where e.payment_attempt_id = ${paymentAttempt.id})
        and not exists (select 1 from public.stripe_reconciliation_case c
          where c.payment_attempt_id = ${paymentAttempt.id} and c.state = 'OPEN')
        then true else false end`,
    }).from(paymentAttempt).where(and(
      eq(paymentAttempt.organizationId, organizationId),
      eq(paymentAttempt.provider, "STRIPE"),
      sql`${paymentAttempt.state} in ('CREATED', 'PENDING')`,
    )).limit(1);
    if (!row) return null;
    const { rows: riskRows } = await tx.execute(sql`select public.gphkm_customer_can_recover_stripe_topup(${row.id}) as allowed`);
    const risk = riskRows[0] as { allowed?: boolean } | undefined;
    return {
      attemptId: row.id,
      amountMinor: row.amountMinor,
      currency: row.currency,
      state: row.state as "CREATED" | "PENDING",
      createdAt: row.createdAt.toISOString(),
      hasCheckoutSession: Boolean(row.hasCheckoutSession),
      canRetrySameRequest: row.canRetrySameRequest,
      canRecover: Boolean(row.hasCheckoutSession) && risk?.allowed === true,
    };
  });
}

type WalletTopUpRecoveryAction = "resume" | "cancel";

export async function recoverCustomerStripeWalletTopUp(
  headers: Headers,
  organizationId: string,
  attemptId: string,
  action: WalletTopUpRecoveryAction,
) {
  if (!UUID.test(attemptId)) throw new Error("Invalid request");
  const attempt = await withOrganizationContext(headers, organizationId, async (tx, role) => {
    if (role !== "OWNER") throw new Error("Forbidden");
    const [row] = await tx.select({
      id: paymentAttempt.id,
      amountMinor: paymentAttempt.amountMinor,
      currency: paymentAttempt.currency,
      state: paymentAttempt.state,
      sessionId: paymentAttempt.providerCheckoutSessionId,
    }).from(paymentAttempt).where(and(
      eq(paymentAttempt.id, attemptId),
      eq(paymentAttempt.organizationId, organizationId),
      eq(paymentAttempt.provider, "STRIPE"),
    )).limit(1);
    if (!row) throw new Error("Top-up attempt unavailable");
    const { rows } = await tx.execute(sql`select public.gphkm_customer_can_recover_stripe_topup(${row.id}) as allowed`);
    return { ...row, recoveryAllowed: (rows[0] as { allowed?: boolean } | undefined)?.allowed === true };
  });

  if (attempt.state === "CANCELED") {
    const underReview = await withOrganizationContext(headers, organizationId, async (tx, role) => {
      if (role !== "OWNER") throw new Error("Forbidden");
      const { rows } = await tx.execute(sql`select public.gphkm_customer_stripe_topup_review_open(${attempt.id}) as review_open`);
      return (rows[0] as { review_open?: boolean } | undefined)?.review_open === true;
    });
    return underReview ? { status: "REVIEW" as const } : { status: "CANCELED" as const };
  }
  if (attempt.state === "SETTLED") return { status: "PROCESSING" as const };
  if (!["CREATED", "PENDING"].includes(attempt.state) || !attempt.sessionId || attempt.currency !== "USD"
      || !attempt.recoveryAllowed) {
    return { status: "REVIEW" as const };
  }

  const runtime = getStripeRuntime();
  if (!runtime) return { status: "REVIEW" as const };
  const expected = {
    attemptId: attempt.id,
    sessionId: attempt.sessionId,
    amountMinor: attempt.amountMinor,
    mode: runtime.mode,
  } as const;
  let session: Stripe.Checkout.Session;
  try {
    session = await runtime.client.checkout.sessions.retrieve(attempt.sessionId);
  } catch {
    return { status: "REVIEW" as const };
  }

  async function recordConfirmedExpiry() {
    return withOrganizationContext(headers, organizationId, async (tx, role) => {
      if (role !== "OWNER") throw new Error("Forbidden");
      const { rows } = await tx.execute(sql`select public.gphkm_cancel_customer_stripe_topup(${attempt.id}, ${attempt.sessionId}) as state`);
      const state = (rows[0] as { state?: string } | undefined)?.state;
      return state === "CANCELED" || state === "REVIEW" ? state : "UNKNOWN";
    });
  }

  if (action === "resume") {
    const inspected = inspectWalletCheckoutSession(session, expected);
    if (inspected.status === "EXPIRED") {
      try {
        const state = await recordConfirmedExpiry();
        return state === "CANCELED" ? { status: "CANCELED" as const }
          : state === "REVIEW" ? { status: "REVIEW" as const } : { status: "REVIEW" as const };
      }
      catch { return { status: "REVIEW" as const }; }
    }
    if (inspected.status !== "RESUMABLE" || !inspected.clientSecret) return { status: inspected.status };
    await withProtectedOrganizationContext(headers, organizationId, async (_tx, role) => {
      if (role !== "OWNER") throw new Error("Forbidden");
    });
    let publishableKey: string;
    try {
      publishableKey = requireStripeWalletPublishableKey(runtime);
    } catch {
      return { status: "REVIEW" as const };
    }
    return { status: "RESUMABLE" as const, clientSecret: inspected.clientSecret, publishableKey, attemptId: attempt.id, amountMinor: attempt.amountMinor };
  }

  const result = await expireOpenWalletCheckoutSession(session, expected, {
    expire: (id) => runtime.client.checkout.sessions.expire(id),
    retrieve: (id) => runtime.client.checkout.sessions.retrieve(id),
  });
  if (result.status !== "EXPIRED") return { status: result.status };

  try {
    const canceled = await recordConfirmedExpiry();
    return canceled === "CANCELED" ? { status: "CANCELED" as const }
      : canceled === "REVIEW" ? { status: "REVIEW" as const } : { status: "REVIEW" as const };
  } catch {
    return { status: "REVIEW" as const };
  }
}

export async function processVerifiedStripeEvent(input: {
  eventId: string;
  eventType: string;
  payloadHash: string;
  objectId: string | null;
  attemptId: string | null;
  checkoutSessionId: string | null;
  paymentIntentId: string | null;
  amountMinor: number | null;
  currency: string | null;
  paymentStatus: string | null;
  eventCreatedAt: Date;
  disputeStatus: string | null;
  disputeId: string | null;
  providerStatus: string | null;
}) {
  const webhookDb = getStripeWebhookDb();
  return webhookDb.transaction(async (tx) => {
    // Supplemental guard for normalized fact attachment. The isolated database
    // role, not this caller-settable GUC, enforces the webhook trust boundary.
    await tx.execute(sql`select set_config('app.stripe_webhook_verified', 'true', true)`);
    const { rows } = await tx.execute(sql`select public.gphkm_process_stripe_event(
      ${input.eventId}, ${input.eventType}, ${input.payloadHash}, ${input.objectId},
      ${input.attemptId}, ${input.checkoutSessionId}, ${input.paymentIntentId},
      ${input.amountMinor}, ${input.currency}, ${input.paymentStatus}, ${input.eventCreatedAt},
      ${input.disputeStatus}, ${input.disputeId}) as result`);
    const result = (rows[0] as { result: string } | undefined)?.result ?? "RECONCILIATION_REQUIRED";
    await tx.execute(sql`select public.gphkm_attach_stripe_event_facts(
      ${input.eventId}, ${input.payloadHash}, ${input.amountMinor}, ${input.currency?.toLowerCase() ?? null}, ${input.providerStatus})`);
    return result;
  });
}

export function requiredStripeWebhookSecret(): string {
  const secret = getStripeWebhookSecret();
  if (!secret) throw new Error("Stripe webhook is not configured");
  return secret;
}

export async function getStripeWalletReconciliation(headers: Headers) {
  const staff = await requireStaffAccess(headers, "wallet.reconcile");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${staff.userId}, true)`);
    const { rows } = await tx.execute(sql`select * from public.gphkm_list_stripe_reconciliation_with_facts()`);
    return rows as Array<{
      provider_event_id: string;
      event_type: string;
      event_state: string;
      received_at: Date;
      payment_attempt_id: string | null;
      organization_id: string | null;
      attempt_state: string | null;
      topup_amount_minor: string | null;
      topup_currency: string | null;
      provider_amount_minor: string | null;
      provider_currency: string | null;
      provider_status: string | null;
      topup_ledger_id: string | null;
      active_hold_minor: string;
      hold_reason: string | null;
    }>;
  });
}

export async function listOpenStripeAttempts(headers: Headers) {
  const staff = await requireStaffAccess(headers, "wallet.reconcile");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${staff.userId}, true)`);
    const { rows } = await tx.execute(sql`select * from public.gphkm_list_open_stripe_attempts()`);
    return rows as Array<{
      payment_attempt_id: string;
      organization_id: string;
      attempt_state: "CREATED" | "PENDING";
      amount_minor: string;
      currency: string;
      created_at: Date;
      updated_at: Date;
      has_provider_session: boolean;
    }>;
  });
}

export async function listAmbiguousStripeCheckoutAttempts(headers: Headers) {
  const staff = await requireStaffAccess(headers, "wallet.reconcile");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${staff.userId}, true)`);
    const { rows } = await tx.execute(sql`select * from public.gphkm_list_ambiguous_stripe_checkout_attempts()`);
    return rows as Array<{
      payment_attempt_id: string;
      organization_id: string;
      amount_minor: string;
      currency: string;
      created_at: Date;
      dispatch_started_at: Date;
      has_related_provider_event: boolean;
      eligible_for_evidence_resolution: boolean;
    }>;
  });
}
