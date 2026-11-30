import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { organization, walletAccount } from "@/db/schema";
import { listing } from "@/db/catalog-schema";
import { customerOrder, customerOrderItem, customerOrderItemMilestone, orderItemFulfillment, orderItemWriting } from "@/db/order-schema";
import { customerCartItem } from "@/db/cart-schema";
import { CUSTOMER_ORDERS_PAGE_SIZE, checkoutDisclosuresAreCurrent, customerOrderPagination, customerOrderProjection, validateCheckoutInput, type CheckoutInput } from "@/modules/orders/checkout";
import { mayRequestContentChange } from "@/modules/orders/content-changes";
import { normalizeRichArticle } from "@/modules/orders/rich-article";
import { customerHomeTimestampIso } from "@/modules/orders/home-summary";
import { isMarketplaceTrialActive } from "@/modules/wallet/marketplace-trial";
import { requireVerifiedCustomer, withOrganizationContext, withProtectedOrganizationContext } from "@/server/identity/customer-context";
import { appendAuditEvent } from "@/server/audit/append";
import { clearCheckedOutCustomerCartItems } from "./cart";
import { validateCustomerCartDraft } from "@/modules/orders/cart";
import type { CustomerCartVersion } from "@/modules/orders/cart";

const MAX_NUMERIC_20 = 10n ** 20n - 1n;

function requestDigest(input: CheckoutInput): string {
  const normalized = input.items.map((item) => ({
    listingId: item.listingId,
    expectedRevision: item.expectedRevision,
    targetUrl: item.targetUrl.trim(),
    anchorText: item.anchorText.trim(),
    instructions: item.instructions?.trim() ?? "",
    articleText: item.useWriting ? null : item.articleText?.trim(),
    writingBrief: item.useWriting ? item.writingBrief?.trim() : null,
    useWriting: item.useWriting === true,
    placementDisclosureVersion: input.disclosureVersions.placementDisclosureVersion,
    writingRefundDisclosureVersion: item.useWriting === true ? input.disclosureVersions.writingRefundDisclosureVersion : null,
    shareWithPublicationPartner: item.shareWithPublicationPartner,
  }));
  return createHash("sha256").update(JSON.stringify({
    items: normalized,
    contentSharingNoticeVersion: input.disclosureVersions.contentSharingNoticeVersion,
    contentPolicyVersion: input.disclosureVersions.contentPolicyVersion,
    acceptContentPolicy: input.acceptContentPolicy,
  })).digest("hex");
}

function listingSnapshot(row: typeof listing.$inferSelect) {
  const retailPrice = Number(row.retailPriceCents);
  const writingPrice = row.writingPriceCents === null ? null : Number(row.writingPriceCents);
  const writingFirst = row.writingFirstDraftCents === null ? null : Number(row.writingFirstDraftCents);
  const writingFinal = row.writingFinalDraftCents === null ? null : Number(row.writingFinalDraftCents);
  if (![retailPrice, writingPrice, writingFirst, writingFinal].every((value) => value === null || Number.isSafeInteger(value))) {
    throw new Error("Listing price is outside the allowed range");
  }
  return {
    listingId: row.id,
    revision: row.revision,
    title: row.title,
    description: row.description,
    countryCode: row.countryCode,
    primaryLanguage: row.primaryLanguage,
    categories: row.categories,
    retailPriceCents: retailPrice,
    linkType: row.linkType,
    linkValidity: row.linkValidity,
    turnaroundDays: row.turnaroundDays,
    allowsSportsAndGaming: row.allowsSportsAndGaming,
    allowsPharmacy: row.allowsPharmacy,
    allowsCrypto: row.allowsCrypto,
    allowsForeignLanguage: row.allowsForeignLanguage,
    sponsoredContentMarking: row.sponsoredContentMarking,
    writingEnabled: row.writingEnabled,
    writingPriceCents: writingPrice,
    writingTurnaroundDays: row.writingTurnaroundDays,
    writingFirstDraftCents: writingFirst,
    writingFinalDraftCents: writingFinal,
    buyerRequirements: row.buyerRequirements,
  };
}

function parseCartVersions(raw: unknown, items: CheckoutInput["items"]): Record<string, CustomerCartVersion> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid order details");
  const versions = raw as Record<string, unknown>;
  if (Object.keys(versions).length !== items.length) throw new Error("Invalid order details");
  const result: Record<string, CustomerCartVersion> = Object.create(null) as Record<string, CustomerCartVersion>;
  for (const item of items) {
    const token = versions[item.listingId];
    if (!token || typeof token !== "object" || Array.isArray(token)) throw new Error("Invalid order details");
    const value = token as Record<string, unknown>;
    if (Object.keys(value).length !== 2 || !Number.isSafeInteger(value.version) || (value.version as number) < 1 ||
        typeof value.generationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.generationId)) {
      throw new Error("Invalid order details");
    }
    result[item.listingId] = { version: value.version as number, generationId: value.generationId };
  }
  if (Object.keys(versions).some((listingId) => !items.some((item) => item.listingId === listingId))) {
    throw new Error("Invalid order details");
  }
  return result;
}

export async function createWalletFundedOrder(headers: Headers, organizationId: string, rawInput: unknown, rawCartVersions: unknown) {
  const errors = validateCheckoutInput(rawInput);
  if (errors.some((error) => error.code === "INVALID_DISCLOSURE_VERSIONS")) throw new Error("Checkout disclosures changed");
  if (errors.length) throw new Error("Invalid order details");
  const submitted = rawInput as CheckoutInput;
  const legacyDigest = requestDigest(submitted);
  const input: CheckoutInput = {
    ...submitted,
    items: submitted.items.map((item) => item.useWriting === true
      ? item
      : { ...item, articleText: normalizeRichArticle(item.articleText, false) }),
  };
  const cartVersions = parseCartVersions(rawCartVersions, input.items);
  const digest = requestDigest(input);
  const actor = await requireVerifiedCustomer(headers);

  return withProtectedOrganizationContext(headers, organizationId, async (tx) => {
    // Match the provider-event lock order so an open Stripe risk case cannot
    // race a wallet debit. The webhook never takes an order lock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('gphkm:wallet-risk:' || ${organizationId}, 0))`);
    const [existing] = await tx.select().from(customerOrder).where(and(
      eq(customerOrder.organizationId, organizationId),
      eq(customerOrder.actorUserId, actor.userId),
      eq(customerOrder.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (existing) {
      if (existing.requestHash !== digest && existing.requestHash !== legacyDigest) throw new Error("Idempotency key was already used for different order details");
      if (existing.checkoutState !== "PAID") throw new Error("Order checkout requires reconciliation");
      return { orderId: existing.id, totalMinor: existing.totalMinor, replayed: true };
    }

    if (!checkoutDisclosuresAreCurrent(input.disclosureVersions)) throw new Error("Checkout disclosures changed");

    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('gphkm:customer-cart:' || ${organizationId}, 0))`);
    const savedRows = await tx.select().from(customerCartItem)
      .where(eq(customerCartItem.organizationId, organizationId));
    if (savedRows.length < input.items.length) throw new Error("Cart has changed. Refresh the shared cart before placing the order.");
    const savedById = new Map(savedRows.map((row) => [row.listingId, row]));
    for (const item of input.items) {
      const saved = savedById.get(item.listingId);
      const cartVersion = cartVersions[item.listingId];
      if (!saved || saved.version !== cartVersion.version || saved.generationId !== cartVersion.generationId ||
          saved.listingRevision !== item.expectedRevision) {
        throw new Error("Cart has changed. Refresh the shared cart before placing the order.");
      }
      const draft = validateCustomerCartDraft(saved.draft);
      if (draft.targetUrl.trim() !== item.targetUrl.trim() ||
          draft.anchorText.trim() !== item.anchorText.trim() ||
          draft.instructions.trim() !== (item.instructions ?? "").trim() ||
          draft.useWriting !== (item.useWriting === true) ||
          (draft.useWriting ? draft.writingBrief.trim() !== (item.writingBrief ?? "").trim()
            : draft.articleText.trim() !== (item.articleText ?? "").trim())) {
        throw new Error("Cart has changed. Refresh the shared cart before placing the order.");
      }
    }

    const now = new Date();
    const [org] = await tx.select({ createdAt: organization.createdAt }).from(organization)
      .where(eq(organization.id, organizationId)).limit(1);
    if (!org) throw new Error("Organization unavailable");
    const trialActive = isMarketplaceTrialActive(org.createdAt, now);
    const { rows: accessRows } = await tx.execute(sql`select public.gphkm_customer_has_marketplace_access(${organizationId}) as active`);
    const paidAccess = (accessRows[0] as { active: boolean } | undefined)?.active === true;
    if (!trialActive && !paidAccess) throw new Error("Marketplace access required");

    const listingIds = input.items.map((item) => item.listingId);
    // Row locks on a customer SELECT are filtered by the staff-only listing
    // UPDATE policy. Use transaction advisory locks shared with staff catalog
    // edits, then read through the normal customer SELECT policy.
    for (const id of [...listingIds].sort()) {
      await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended('gphkm:catalog-listing:' || ${id}, 0))`);
    }
    const rows = await tx.select().from(listing).where(inArray(listing.id, listingIds));
    if (rows.length !== input.items.length || rows.some((row) => row.status !== "LIVE")) throw new Error("One or more listings are unavailable");
    const byId = new Map(rows.map((row) => [row.id, row]));
    const orderId = randomUUID();
    const prepared = input.items.map((item) => {
      const row = byId.get(item.listingId);
      if (!row) throw new Error("One or more listings are unavailable");
      if (row.revision !== item.expectedRevision) throw new Error("One or more listings changed. Refresh your cart and review the updated details.");
      const useWriting = item.useWriting === true;
      if (useWriting && !row.writingEnabled) throw new Error("Writing is not available for one or more listings");
      const placement = BigInt(row.retailPriceCents);
      const writing = useWriting ? BigInt(row.writingPriceCents ?? "-1") : 0n;
      const first = useWriting ? BigInt(row.writingFirstDraftCents ?? "-1") : 0n;
      const final = useWriting ? BigInt(row.writingFinalDraftCents ?? "-1") : 0n;
      if (placement <= 0n || writing < 0n || first < 0n || final < 0n || first + final !== writing) throw new Error("Listing price is unavailable");
      return { id: randomUUID(), input: item, row, useWriting, placement, writing, first, final };
    });
    const placementTotal = prepared.reduce((sum, item) => sum + item.placement, 0n);
    const writingTotal = prepared.reduce((sum, item) => sum + item.writing, 0n);
    const total = placementTotal + writingTotal;
    if (total <= 0n || total > MAX_NUMERIC_20 || placementTotal > MAX_NUMERIC_20 || writingTotal > MAX_NUMERIC_20) {
      throw new Error("Order total is outside the allowed range");
    }

    // The wallet-risk advisory lock acquired above also serializes spends and
    // holds. The runtime role intentionally cannot row-lock wallet_account.
    const [afterLock] = await tx.select().from(customerOrder).where(and(
      eq(customerOrder.organizationId, organizationId),
      eq(customerOrder.actorUserId, actor.userId),
      eq(customerOrder.idempotencyKey, input.idempotencyKey),
    )).limit(1);
    if (afterLock) {
      if (afterLock.requestHash !== digest) throw new Error("Idempotency key was already used for different order details");
      if (afterLock.checkoutState !== "PAID") throw new Error("Order checkout requires reconciliation");
      return { orderId: afterLock.id, totalMinor: afterLock.totalMinor, replayed: true };
    }
    const [wallet] = await tx.select({ balanceMinor: walletAccount.balanceMinor }).from(walletAccount)
      .where(eq(walletAccount.organizationId, organizationId)).limit(1);
    if (!wallet) throw new Error("Wallet unavailable");
    const { rows: holdRows } = await tx.execute(sql`select public.gphkm_customer_wallet_held_total(${organizationId}) as amount_minor`);
    const heldMinor = (holdRows[0] as { amount_minor: string } | undefined)?.amount_minor ?? "0";
    const available = BigInt(wallet.balanceMinor) - BigInt(heldMinor);
    if (available < total) throw new Error("Insufficient available wallet balance");

    await tx.insert(customerOrder).values({
      id: orderId,
      organizationId,
      actorUserId: actor.userId,
      idempotencyKey: input.idempotencyKey,
      requestHash: digest,
      currency: "USD",
      placementTotalMinor: placementTotal.toString(),
      writingTotalMinor: writingTotal.toString(),
      totalMinor: total.toString(),
      contentSharingNoticeVersion: input.disclosureVersions.contentSharingNoticeVersion,
      contentPolicyVersion: input.disclosureVersions.contentPolicyVersion,
      contentPolicyAcceptedAt: now,
    });
    await tx.insert(customerOrderItem).values(prepared.map(({ id, input: item, row, useWriting, placement, writing, first, final }) => ({
      id,
      orderId,
      listingId: row.id,
      listingRevision: row.revision,
      customerListingSnapshot: listingSnapshot(row),
      placementDisclosureVersion: input.disclosureVersions.placementDisclosureVersion,
      writingRefundDisclosureVersion: useWriting ? input.disclosureVersions.writingRefundDisclosureVersion : null,
      placementPriceMinor: placement.toString(),
      writingSelected: useWriting,
      writingPriceMinor: writing.toString(),
      writingFirstStageMinor: first.toString(),
      writingFinalStageMinor: final.toString(),
      targetUrl: item.targetUrl.trim(),
      anchorText: item.anchorText.trim(),
      instructions: item.instructions?.trim() ?? "",
      articleText: useWriting ? null : item.articleText!.trim(),
      writingBrief: useWriting ? item.writingBrief!.trim() : null,
      supplierSharingConsented: true,
      consentNoticeVersion: input.disclosureVersions.contentSharingNoticeVersion,
    })));
    const writingRows = prepared.filter((item) => item.useWriting).map((item) => ({ orderItemId: item.id }));
    if (writingRows.length) await tx.insert(orderItemWriting).values(writingRows);

    const result = await tx.execute(sql`select public.gphkm_finalize_order_checkout(${orderId}) as ledger_id`);
    const ledgerId = (result as unknown as { rows: Array<{ ledger_id: string }> }).rows[0]?.ledger_id;
    if (!ledgerId) throw new Error("Checkout requires reconciliation");
    await appendAuditEvent(tx, {
      organizationId,
      actorUserId: actor.userId,
      action: "ORDER_CHECKOUT_COMPLETED",
      targetType: "CUSTOMER_ORDER",
      targetId: orderId,
      metadata: { itemCount: prepared.length, amountMinor: total.toString(), result: "PAID" },
    });
    await clearCheckedOutCustomerCartItems(tx, organizationId, input.items.map((item) => item.listingId), cartVersions);
    return { orderId, totalMinor: total.toString(), currency: "USD" as const, replayed: false };
  });
}

export async function getMyOrders(headers: Headers, organizationId: string, limit = 50) {
  return (await getMyOrdersPage(headers, organizationId, 1, "all", limit)).orders;
}

export async function getCustomerOrderHomeSummary(headers: Headers, organizationId: string) {
  const actor = await requireVerifiedCustomer(headers);
  return withOrganizationContext(headers, organizationId, async (tx, role) => {
    const scope = [eq(customerOrder.organizationId, organizationId)];
    if (role === "MEMBER") scope.push(eq(customerOrder.actorUserId, actor.userId));

    const [counts] = await tx.select({
      orderCount: sql<number>`count(distinct ${customerOrder.id})::integer`,
      placementCount: sql<number>`count(${customerOrderItem.id})::integer`,
      activePlacementCount: sql<number>`(count(${customerOrderItem.id}) filter (where
        ${orderItemFulfillment.customerStatus} is null or
        ${orderItemFulfillment.customerStatus} not in ('COMPLETE', 'RESOLVED', 'CANCELLED', 'REFUNDED')))::integer`,
    }).from(customerOrder)
      .leftJoin(customerOrderItem, eq(customerOrderItem.orderId, customerOrder.id))
      .leftJoin(orderItemFulfillment, eq(orderItemFulfillment.orderItemId, customerOrderItem.id))
      .where(and(...scope));

    const recentActivity = await tx.select({
      orderId: customerOrder.id,
      orderItemId: customerOrderItem.id,
      title: sql<string>`coalesce(${customerOrderItem.customerListingSnapshot}->>'title', 'Website placement')`,
      status: sql<string>`coalesce(${orderItemFulfillment.customerStatus}, 'ORDER_RECEIVED')`,
      updatedAt: sql<Date>`coalesce(${orderItemFulfillment.updatedAt}, ${customerOrder.createdAt})`,
      nextUpdateAt: orderItemFulfillment.nextUpdateAt,
    }).from(customerOrder)
      .innerJoin(customerOrderItem, eq(customerOrderItem.orderId, customerOrder.id))
      .leftJoin(orderItemFulfillment, eq(orderItemFulfillment.orderItemId, customerOrderItem.id))
      .where(and(...scope))
      .orderBy(desc(sql`coalesce(${orderItemFulfillment.updatedAt}, ${customerOrder.createdAt})`), desc(customerOrderItem.id))
      .limit(4);

    return {
      orderCount: counts?.orderCount ?? 0,
      placementCount: counts?.placementCount ?? 0,
      activePlacementCount: counts?.activePlacementCount ?? 0,
      recentActivity: recentActivity.map((row) => ({
        ...row,
        updatedAt: customerHomeTimestampIso(row.updatedAt)!,
        nextUpdateAt: customerHomeTimestampIso(row.nextUpdateAt),
      })),
    };
  });
}

export type CustomerOrdersView = "all" | "current" | "history";

export async function getMyOrdersPage(
  headers: Headers,
  organizationId: string,
  requestedPage: unknown = 1,
  view: CustomerOrdersView = "all",
  pageSize = CUSTOMER_ORDERS_PAGE_SIZE,
) {
  const actor = await requireVerifiedCustomer(headers);
  return withOrganizationContext(headers, organizationId, async (tx, role) => {
    // A customer request must not inherit a staff RLS policy if the same user
    // also has staff authority. Members see only orders they submitted.
    const scope = [eq(customerOrder.organizationId, organizationId)];
    if (role === "MEMBER") scope.push(eq(customerOrder.actorUserId, actor.userId));

    // Apply the lifecycle filter before both count and pagination so records do
    // not disappear from a page while still affecting its page count. Missing
    // fulfillment rows fail safe into Current orders until they are repaired.
    const hasActivePlacement = sql`exists (
      select 1
      from public.customer_order_item as item
      left join public.order_item_fulfillment as fulfillment
        on fulfillment.order_item_id = item.id
      where item.order_id = ${customerOrder.id}
        and (fulfillment.order_item_id is null or fulfillment.customer_status not in ('COMPLETE', 'RESOLVED'))
    )`;
    const hasRecentlyFinishedPlacement = sql`exists (
      select 1
      from public.customer_order_item as item
      inner join public.order_item_fulfillment as fulfillment
        on fulfillment.order_item_id = item.id
      where item.order_id = ${customerOrder.id}
        and fulfillment.customer_status in ('COMPLETE', 'RESOLVED')
        and coalesce(
          (
            select milestone.occurred_at
            from public.customer_order_item_milestone as milestone
            where milestone.order_item_id = item.id
              and milestone.status = fulfillment.customer_status
            order by milestone.occurred_at desc, milestone.id desc
            limit 1
          ),
          fulfillment.updated_at
        ) >= CURRENT_TIMESTAMP - INTERVAL '48 hours'
    )`;
    if (view === "current") scope.push(or(hasActivePlacement, hasRecentlyFinishedPlacement)!);
    if (view === "history") scope.push(sql`not (${hasActivePlacement}) and not (${hasRecentlyFinishedPlacement})`);

    const [count] = await tx.select({ total: sql<number>`count(*)::integer` }).from(customerOrder).where(and(...scope));
    const pagination = customerOrderPagination(requestedPage, count.total, Math.min(pageSize, CUSTOMER_ORDERS_PAGE_SIZE));
    const ordering = view === "current"
      ? [desc(hasActivePlacement), desc(customerOrder.createdAt), desc(customerOrder.id)]
      : [desc(customerOrder.createdAt), desc(customerOrder.id)];
    const rows = await tx.select().from(customerOrder)
      .where(and(...scope))
      .orderBy(...ordering).limit(pagination.limit).offset(pagination.offset);
    const ids = rows.map((row) => row.id);
    if (!ids.length) return { ...pagination, orders: [] };
    const items = await tx.select().from(customerOrderItem)
      .where(inArray(customerOrderItem.orderId, ids))
      .orderBy(desc(customerOrderItem.createdAt));
    const itemIds = items.map((item) => item.id);
    const cancellationRows = itemIds.length ? await tx.execute<{
      id: string; orderItemId: string; state: string; reason: string; decisionReason: string | null; refundMinor: string; requestedAt: Date;
    }>(sql`
      select id, "orderItemId", state, reason, "decisionReason", "refundMinor", "requestedAt"
      from (
        select cancellation.id,
          cancellation.order_item_id as "orderItemId",
          cancellation.state,
          cancellation.reason,
          cancellation.decision_reason as "decisionReason",
          cancellation.refund_minor as "refundMinor",
          cancellation.requested_at as "requestedAt",
          row_number() over (
            partition by cancellation.order_item_id
            order by cancellation.requested_at desc, cancellation.id desc
          ) as history_rank
        from public.order_item_cancellation_request cancellation
        where cancellation.organization_id = ${organizationId}
          and cancellation.order_item_id in (${sql.join(itemIds.map((id) => sql`${id}`), sql`, `)})
      ) recent
      where history_rank <= 20
      order by "orderItemId", "requestedAt", id
    `) : { rows: [] };
    const fulfillment = itemIds.length ? await tx.select({
      orderItemId: orderItemFulfillment.orderItemId,
      customerStatus: orderItemFulfillment.customerStatus,
      state: orderItemFulfillment.state,
      handedOffAt: orderItemFulfillment.handedOffAt,
      workStartedAt: orderItemFulfillment.workStartedAt,
      updatedAt: orderItemFulfillment.updatedAt,
      nextUpdateAt: orderItemFulfillment.nextUpdateAt,
    }).from(orderItemFulfillment).where(inArray(orderItemFulfillment.orderItemId, itemIds)) : [];
    const milestoneRows = itemIds.length ? await tx.select({
      orderItemId: customerOrderItemMilestone.orderItemId,
      status: customerOrderItemMilestone.status,
      nextUpdateAt: customerOrderItemMilestone.nextUpdateAt,
      occurredAt: customerOrderItemMilestone.occurredAt,
    }).from(customerOrderItemMilestone).where(inArray(customerOrderItemMilestone.orderItemId, itemIds))
      .orderBy(desc(customerOrderItemMilestone.occurredAt), desc(customerOrderItemMilestone.id)) : [];
    const { rows: evidence } = itemIds.length ? await tx.execute<{ orderItemId: string; liveUrl: string }>(sql`
      select order_item_id as "orderItemId", live_url as "liveUrl"
      from public.gphkm_customer_live_publication_urls(array[${sql.join(itemIds.map((id) => sql`${id}`), sql`, `)}]::text[])
    `) : { rows: [] };
    const ownOrderIds = new Set(rows.filter((order) => order.actorUserId === actor.userId).map((order) => order.id));
    const writingItemIds = items.filter((item) => ownOrderIds.has(item.orderId)).map((item) => item.id);
    const writingRows = writingItemIds.length ? await tx.select({
      orderItemId: orderItemWriting.orderItemId, state: orderItemWriting.state,
      firstDraftText: orderItemWriting.firstDraftText, revisionRequestText: orderItemWriting.revisionRequestText,
      finalDraftText: orderItemWriting.finalDraftText, approvedArticleText: orderItemWriting.approvedArticleText,
      writingRefundMinor: orderItemWriting.writingRefundMinor,
    }).from(orderItemWriting).where(inArray(orderItemWriting.orderItemId, writingItemIds)) : [];
    const fulfillmentByItem = new Map(fulfillment.map((row) => [row.orderItemId, row]));
    const cancellationHistoryByItem = new Map<string, Array<{
      id: string; state: string; reason: string; decisionReason: string | null; refundMinor: string; requestedAt: string;
    }>>();
    for (const row of cancellationRows.rows) {
      const history = cancellationHistoryByItem.get(row.orderItemId) ?? [];
      history.push({
        id: row.id, state: row.state, reason: row.reason, decisionReason: row.decisionReason,
        refundMinor: row.refundMinor, requestedAt: row.requestedAt.toISOString(),
      });
      cancellationHistoryByItem.set(row.orderItemId, history);
    }
    const milestonesByItem = new Map<string, Array<{ status: string; nextUpdateAt: string | null; occurredAt: string }>>();
    for (const row of milestoneRows) {
      const history = milestonesByItem.get(row.orderItemId) ?? [];
      history.push({ status: row.status, nextUpdateAt: row.nextUpdateAt?.toISOString() ?? null, occurredAt: row.occurredAt.toISOString() });
      milestonesByItem.set(row.orderItemId, history);
    }
    const writingByItem = new Map(writingRows.map((row) => [row.orderItemId, row]));
    const urlsByItem = new Map<string, string[]>();
    for (const row of evidence) urlsByItem.set(row.orderItemId, [...(urlsByItem.get(row.orderItemId) ?? []), row.liveUrl]);
    type CustomerOrderItem = (typeof items)[number] & {
      lastUpdatedAt?: string | null; nextUpdateAt?: string | null; publicationUrls: string[];
      milestoneHistory: Array<{ status: string; nextUpdateAt: string | null; occurredAt: string }>;
      cancellationHistory: Array<{ id: string; state: string; reason: string; decisionReason: string | null; refundMinor: string; requestedAt: string }>;
      canRequestContentChange: boolean;
      writingWorkflow: null | { state: string; firstDraftText: string | null; revisionRequestText: string | null; finalDraftText: string | null; approvedArticleText: string | null; writingRefundMinor: string };
    };
    const byOrder = new Map<string, CustomerOrderItem[]>();
    for (const item of items) {
      const progress = fulfillmentByItem.get(item.id);
      const writing = writingByItem.get(item.id);
      const customerItem: CustomerOrderItem = {
        ...item,
        ...(progress ? {
          customerStatus: progress.customerStatus,
          lastUpdatedAt: progress.updatedAt.toISOString(),
          nextUpdateAt: progress.nextUpdateAt?.toISOString() ?? null,
        } : {}),
        canRequestContentChange: Boolean(progress && !progress.workStartedAt && ownOrderIds.has(item.orderId)
          && (!item.writingSelected || writing?.approvedArticleText || writing?.state === "CUSTOMER_DECLINED_FINAL")
          && mayRequestContentChange({
          requesterId: actor.userId, ordererId: actor.userId, handedOffAt: progress.handedOffAt, state: progress.state,
        })),
        publicationUrls: urlsByItem.get(item.id) ?? [],
        milestoneHistory: milestonesByItem.get(item.id) ?? [],
        cancellationHistory: cancellationHistoryByItem.get(item.id) ?? [],
        writingWorkflow: writing ? {
          state: writing.state, firstDraftText: writing.firstDraftText, revisionRequestText: writing.revisionRequestText,
          finalDraftText: writing.finalDraftText, approvedArticleText: writing.approvedArticleText,
          writingRefundMinor: writing.writingRefundMinor,
        } : null,
      };
      byOrder.set(item.orderId, [...(byOrder.get(item.orderId) ?? []), customerItem]);
    }
    return { ...pagination, orders: rows.map((order) => customerOrderProjection({ ...order, items: byOrder.get(order.id) ?? [] }, actor.userId)) };
  });
}

export async function getMyOrderItemForSupport(headers: Headers, organizationId: string, itemId: string) {
  const actor = await requireVerifiedCustomer(headers);
  return withOrganizationContext(headers, organizationId, async (tx, role) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(itemId)) return null;
    const scope = [eq(customerOrder.organizationId, organizationId), eq(customerOrder.checkoutState, "PAID"), eq(customerOrderItem.id, itemId)];
    if (role === "MEMBER") scope.push(eq(customerOrder.actorUserId, actor.userId));
    const [item] = await tx.select({ id: customerOrderItem.id, orderId: customerOrder.id,
      title: sql<unknown>`${customerOrderItem.customerListingSnapshot}->>'title'`,
    }).from(customerOrderItem).innerJoin(customerOrder, eq(customerOrder.id, customerOrderItem.orderId))
      .where(and(...scope)).limit(1);
    return item ? { id: item.id, orderId: item.orderId, label: `${typeof item.title === "string" ? item.title : "Placement"} · Order ${item.orderId.slice(0, 8)}` } : null;
  });
}

export async function getMyOrderForSupport(headers: Headers, organizationId: string, orderId: string) {
  return withOrganizationContext(headers, organizationId, async (tx) => {
    const [order] = await tx.select({ id: customerOrder.id }).from(customerOrder).where(and(
      eq(customerOrder.id, orderId), eq(customerOrder.organizationId, organizationId),
      sql`public.gphkm_customer_can_read_order(${customerOrder.id}, nullif(current_setting('app.user_id', true), ''), ${organizationId})`,
    )).limit(1);
    return order ?? null;
  });
}
