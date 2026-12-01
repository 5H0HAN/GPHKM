import { headers } from "next/headers";
import Link from "next/link";
import { randomUUID } from "node:crypto";
import { getMyOrdersPage, type CustomerOrdersView } from "@/server/orders/checkout";
import { updateCustomerWritingAction } from "./actions";
import { OrderItemCancellationForm, OrderItemCancellationHistory } from "./cancellation-form";
import { ContentChangeForm } from "./content-change-form";
import { listContentChangesForCustomerBatch, type CustomerContentChange } from "@/server/orders/content-changes";
import { loadCustomerWorkspace, selectedOrganizationId } from "../workspace";
import { listCustomerEquivalentOffers } from "@/server/fulfillment/equivalent-offers";
import { EquivalentOfferCard } from "./equivalent-offer-card";
import { logSafeFailure } from "@/server/observability/safe-log";
import { customerOrderStages, customerStageSummary } from "@/modules/fulfillment/console";
import styles from "../customer.module.css";
import { RichArticleView } from "@/components/rich-article-view";

function milestoneLabel(value: string) {
  return customerStageSummary(value).label;
}

function dollars(minor: string) {
  const amount = BigInt(minor);
  return `$${(amount / 100n).toLocaleString("en-US")}.${(amount % 100n).toString().padStart(2, "0")}`;
}

function date(value: string, withTime = false) {
  return new Date(value).toLocaleString("en-US", {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const, timeZone: "UTC" } : { timeZone: "UTC" }),
  });
}

function feedbackMessage(params: { placed?: string; writingUpdated?: string; writingError?: string; cancellationRequested?: string; cancellationError?: string; cancellationUpdated?: string; changeSubmitted?: string; changeConsented?: string; recipientConsented?: string; changeError?: string; equivalentUpdated?: string; equivalentError?: string }) {
  if (params.placed) return { kind: "success", text: "Your order is in. We’ll keep you updated as each placement moves forward." };
  if (params.writingUpdated) return { kind: "success", text: "Your writing decision was saved." };
  if (params.cancellationRequested) return { kind: "success", text: "Your cancellation request was sent for review." };
  if (params.cancellationUpdated) return { kind: "success", text: "The cancellation decision was saved. Check the placement for its latest status and any wallet credit." };
  if (params.changeSubmitted) return { kind: "success", text: "Your content change request was sent for review." };
  if (params.changeConsented && params.recipientConsented) return { kind: "success", text: "Your approval was saved. The placement below shows its latest progress." };
  if (params.changeConsented) return { kind: "success", text: "Your approval was saved. GPHKM will prepare the updated placement instructions." };
  if (params.equivalentUpdated === "accepted") return { kind: "success", text: "Your approval was recorded at the same order price. GPHKM is preparing the placement." };
  if (params.equivalentUpdated === "declined") return { kind: "success", text: "Your decision was recorded. Check your Support request for next steps." };
  if (params.writingError) return { kind: "error", text: "That writing action is no longer available. Refresh the order and review the current draft." };
  if (params.cancellationError) return { kind: "error", text: "That cancellation action is no longer available. Refresh the order and review its current status." };
  if (params.changeError) return { kind: "error", text: "That content change is no longer available. Refresh the order and review its current status." };
  if (params.equivalentError) return { kind: "error", text: "That placement option is no longer available. Refresh the order or contact Support." };
  return null;
}

export type OrdersSearchParams = {
  organizationId?: string | string[];
  page?: string | string[];
  placed?: string;
  writingUpdated?: string;
  writingError?: string;
  cancellationRequested?: string;
  cancellationError?: string;
  cancellationUpdated?: string;
  changeSubmitted?: string;
  changeConsented?: string;
  recipientConsented?: string;
  changeError?: string;
  equivalentUpdated?: string;
  equivalentError?: string;
};

export async function CustomerOrdersView({ searchParams, view }: {
  searchParams: Promise<OrdersSearchParams>;
  view: Exclude<CustomerOrdersView, "all">;
}) {
  const workspace = await loadCustomerWorkspace();
  if (!workspace.authenticated) return null;
  const params = await searchParams;
  const organizationId = selectedOrganizationId(workspace.organizations, Array.isArray(params.organizationId) ? params.organizationId[0] : params.organizationId);
  if (!organizationId) return <div className={styles.error}>An organization is required to view orders.</div>;

  let result;
  try {
    result = await getMyOrdersPage(await headers(), organizationId, params.page, view);
  } catch {
    return <div className={styles.error} role="alert">Order details could not be loaded. Refresh or contact Support if this continues.</div>;
  }

  const { orders, page, totalPages } = result;
  const basePath = view === "current" ? "/customer/orders" : "/customer/orders/history";
  const pageHref = (target: number) => `${basePath}?organizationId=${encodeURIComponent(organizationId)}&page=${target}`;
  const viewHref = (target: Exclude<CustomerOrdersView, "all">) => `${target === "current" ? "/customer/orders" : "/customer/orders/history"}?organizationId=${encodeURIComponent(organizationId)}`;
  const requestHeaders = await headers();
  const itemIds = orders.flatMap((order) => order.items.map((item) => item.id));
  let contentChanges: Map<string, CustomerContentChange[]> = new Map();
  let contentChangesUnavailable = false;
  try {
    contentChanges = await listContentChangesForCustomerBatch(requestHeaders, organizationId, itemIds);
  } catch (error) {
    contentChangesUnavailable = true;
    logSafeFailure("customer_content_changes_load_failed", error, randomUUID(), { organizationId });
  }
  const offerRows = view === "current"
    ? await listCustomerEquivalentOffers(requestHeaders, organizationId, itemIds).catch(() => [])
    : [];
  const offersByItem = new Map<string, typeof offerRows>();
  for (const offer of offerRows) offersByItem.set(offer.orderItemId, [...(offersByItem.get(offer.orderItemId) ?? []), offer]);
  const feedback = feedbackMessage(params);
  const placementCount = orders.reduce((count, order) => count + order.items.length, 0);

  return <div className={styles.ordersPage}>
    <header className={styles.ordersHeading}>
      <div>
        <h1>{view === "current" ? "Orders" : "Order history"}</h1>
        <p>{view === "current"
          ? "Follow active placements here. Finished orders stay here for 48 hours after their final placement, then move to Order history."
          : "Review completed and resolved placements. Orders move here 48 hours after their final placement is finished."}</p>
      </div>
      <Link className={styles.ordersBrowseLink} href={`/customer/catalog?organizationId=${encodeURIComponent(organizationId)}&view=marketplace`}>Browse marketplace</Link>
    </header>

    <nav className={styles.ordersViews} aria-label="Order views">
      <Link className={styles.ordersViewLink} href={viewHref("current")} aria-current={view === "current" ? "page" : undefined}>Current orders</Link>
      <Link className={styles.ordersViewLink} href={viewHref("history")} aria-current={view === "history" ? "page" : undefined}>Order history</Link>
    </nav>

    {feedback && <p className={feedback.kind === "error" ? styles.ordersError : styles.ordersNotice} role={feedback.kind === "error" ? "alert" : "status"}>{feedback.text}</p>}
    {contentChangesUnavailable && <p className={styles.ordersError} role="alert">{view === "current"
      ? "Order approval details could not be loaded. Refresh this page before taking any approval action."
      : "Some approved content details could not be loaded. Refresh this page before relying on this order summary."}</p>}

    {orders.length > 0 && <div className={styles.ordersContext}>
      <span>{placementCount} placement{placementCount === 1 ? "" : "s"} across {orders.length} order{orders.length === 1 ? "" : "s"} on this page</span>
      <span>Times are shown in UTC.</span>
    </div>}

    {!orders.length ? <section className={styles.ordersEmpty}>
      <span className={styles.ordersEmptyMark} aria-hidden="true">G</span>
      <h2>{view === "current" ? "No current orders" : "No order history yet"}</h2>
      <p>{view === "current"
        ? "New placements will appear here while they are in progress. Finished orders remain here for 48 hours after their last placement before moving to Order history."
        : "An order moves here 48 hours after all of its placements are complete or resolved. You can return to current orders at any time."}</p>
      {view === "current"
        ? <Link className={styles.ordersPrimaryLink} href={`/customer/catalog?organizationId=${encodeURIComponent(organizationId)}&view=marketplace`}>Explore the marketplace</Link>
        : <Link className={styles.ordersPrimaryLink} href={viewHref("current")}>View current orders</Link>}
    </section> : <div className={styles.ordersList}>
      {orders.map((order) => <article className={styles.orderCard} key={order.id}>
        <header className={styles.orderCardHeader}>
          <div>
            <h2 className={styles.orderCardTitle}>Order <span>#{order.id.slice(0, 8).toUpperCase()}</span></h2>
            {order.items.length > 1 && <p className={styles.orderOverallStatus}>Overall progress: {milestoneLabel(order.status)}</p>}
            <p className={styles.orderDate}>Placed <time dateTime={order.createdAt}>{date(order.createdAt)}</time> <span aria-hidden="true">·</span> {order.items.length} placement{order.items.length === 1 ? "" : "s"}</p>
          </div>
          <div className={styles.orderTotal}><span>Order total</span><strong>{dollars(order.totalMinor)}</strong></div>
        </header>
        <p className={styles.orderSupportLink}><Link href={`/customer/support?organizationId=${encodeURIComponent(organizationId)}&orderId=${encodeURIComponent(order.id)}`}>Open this order’s Support conversation</Link></p>

        <div className={styles.placementList}>
          {order.items.map((item) => {
            const title = typeof item.listing.title === "string" ? item.listing.title : "Website placement";
            const lastUpdatedAt = item.lastUpdatedAt ?? order.createdAt;
            const changes = contentChanges.get(item.id) ?? [];
            const latestChange = changes[0];
            const latestConsented = changes.find((change) => change.status === "CONSENTED")?.approvedContent ?? null;
            const pendingConsent = latestChange?.status === "APPROVED_AWAITING_CONSENT" && latestChange.approvedContent
              ? { requestId: latestChange.id, purpose: latestChange.purpose, content: latestChange.approvedContent } : null;
            const staleReconsent = latestChange?.purpose === "RECIPIENT_RECONSENT" && latestChange.status === "STALE";
            const canRequestChange = !contentChangesUnavailable && item.canRequestContentChange
              && latestChange?.status !== "APPROVED_AWAITING_CONSENT" && latestChange?.status !== "REQUESTED";
            const currentIndex = customerStageSummary(item.status).index;
            const terminal = item.status === "COMPLETE" || item.status === "RESOLVED";
            const canManagePlacement = view === "current" && !terminal;
            const writingNeedsReview = item.writingWorkflow?.state === "FIRST_DRAFT_READY" || item.writingWorkflow?.state === "FINAL_DRAFT_READY";

            return <section className={styles.placementCard} key={item.id} aria-labelledby={`placement-${item.id}`}>
              <div className={styles.placementHeader}>
                <div className={styles.placementName}>
                  <span className={styles.placementMark} aria-hidden="true">↗</span>
                  <div><h3 id={`placement-${item.id}`}>{title}</h3><span className={terminal ? styles.statusComplete : styles.statusActive}>{milestoneLabel(item.status)}</span></div>
                </div>
                <strong className={styles.placementPrice}>{dollars((BigInt(item.placementPriceMinor) + BigInt(item.writingPriceMinor)).toString())}</strong>
              </div>

              {!terminal && <ol className={styles.progressTrack} aria-label={`Progress for ${title}`}>
                {customerOrderStages.map(([key, milestone], index) => {
                  const reached = currentIndex >= 0 && index <= currentIndex;
                  const current = key === item.status;
                  return <li key={key} className={`${reached ? styles.progressReached : ""} ${current ? styles.progressCurrent : ""}`} aria-current={current ? "step" : undefined}>
                    <span className={styles.progressDot} aria-hidden="true" />
                    <span>{milestone}</span>
                  </li>;
                })}
              </ol>}
              {terminal && <p className={styles.completeNote}>{item.status === "RESOLVED" ? "This placement has been resolved." : "This placement is complete."}</p>}
              {view === "current" && staleReconsent && <p role="status" className={styles.orderWorkflowNotice}>
                The previous sharing approval is no longer valid because the fulfillment contact or delivery status changed. It did not authorize a new send. GPHKM must request fresh confirmation before continuing.
              </p>}

              <div className={styles.updateRow}>
                <p><span>Last updated</span><time dateTime={lastUpdatedAt}>{date(lastUpdatedAt, true)} UTC</time></p>
                <p><span>Next update</span>{item.nextUpdateAt ? <time dateTime={item.nextUpdateAt}>{date(item.nextUpdateAt)}</time> : terminal ? <span className={styles.pendingDate}>No further update scheduled</span> : <span className={styles.pendingDate}>To be scheduled</span>}</p>
              </div>

              {canManagePlacement && <div className={styles.placementActions}>
                {writingNeedsReview && <a href={`#writing-${item.id}`}>Review your draft</a>}
              </div>}

              {canManagePlacement && pendingConsent?.purpose === "RECIPIENT_RECONSENT" && <ContentChangeForm organizationId={organizationId} itemId={item.id}
                canAct={order.isOrderer} writingSelected={item.writingSelected} writingStopped={item.writingWorkflow?.state === "CUSTOMER_DECLINED_FINAL"} targetUrl={pendingConsent.content.targetUrl}
                anchorText={pendingConsent.content.anchorText} articleText={pendingConsent.content.articleText}
                canRequest={false} approvedChange={pendingConsent} />}

              <details className={styles.orderDetails}>
                <summary>Placement details and updates</summary>
                <div className={styles.detailsBody}>
                  {item.milestoneHistory.length > 0 && <section className={styles.historyBlock} aria-label="Placement update history">
                    <h4>Progress history</h4>
                    <ol>{[...item.milestoneHistory].reverse().map((milestone) => <li key={`${milestone.status}-${milestone.occurredAt}-${milestone.nextUpdateAt ?? ""}`}>
                      <strong>{milestoneLabel(milestone.status)}</strong>
                      <time dateTime={milestone.occurredAt}>{date(milestone.occurredAt, true)} UTC</time>
                      {milestone.nextUpdateAt && <span>Next update by {date(milestone.nextUpdateAt)}</span>}
                    </li>)}</ol>
                  </section>}
                  <dl className={styles.placementFacts}>
                    <div><dt>Destination URL</dt><dd className={styles.customerOrderText}>{latestConsented?.targetUrl ?? item.targetUrl}</dd></div>
                    <div><dt>Anchor text</dt><dd>{latestConsented?.anchorText ?? item.anchorText}</dd></div>
                    {(latestConsented?.instructions ?? item.instructions) && <div><dt>Publication instructions</dt><dd>{latestConsented?.instructions ?? item.instructions}</dd></div>}
                  </dl>
                  {item.publicationUrls.length > 0 && <section className={styles.liveLinks}>
                    <h4>Published link</h4>
                    <ul>{item.publicationUrls.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noopener noreferrer">Open live publication{item.publicationUrls.length > 1 ? ` ${index + 1}` : ""}</a></li>)}</ul>
                    <p>Google indexing: {item.googleIndexingStatus === "UNKNOWN" ? "Unknown. GPHKM does not currently verify indexing." : "Not available."}</p>
                  </section>}
                  <details className={styles.subDetails}>
                    <summary>{item.writingSelected ? "View writing brief" : "View submitted article"}</summary>
                    {item.writingSelected ? <pre>{item.writingBrief}</pre> : <RichArticleView value={item.articleText} />}
                  </details>
                </div>
              </details>

              {canManagePlacement && item.writingSelected && <details className={styles.writingPanel} id={`writing-${item.id}`} open={writingNeedsReview}>
                <summary>{writingNeedsReview ? "Your review is needed: GPHKM Writing" : "GPHKM Writing"}</summary>
                <div className={styles.detailsBody}>
                  {!item.writingWorkflow && <p>This writing item is visible to the person who placed the order.</p>}
                  {item.writingWorkflow?.state === "WAITING_FOR_FIRST_DRAFT" && <p>Your brief is being prepared. Placement instructions will wait until you approve the article.</p>}
                  {item.writingWorkflow?.state === "FIRST_DRAFT_READY" && <>
                    <p>Review the complete first draft. Approving it completes the writing service, or you can request the included revision.</p>
                    <pre>{item.writingWorkflow.firstDraftText}</pre>
                    <div className={styles.writingActions}>
                      <form action={updateCustomerWritingAction}>
                        <input type="hidden" name="organizationId" value={organizationId} /><input type="hidden" name="itemId" value={item.id} /><input type="hidden" name="command" value="APPROVE" />
                        <button type="submit">Approve this draft</button>
                      </form>
                      <form action={updateCustomerWritingAction}>
                        <input type="hidden" name="organizationId" value={organizationId} /><input type="hidden" name="itemId" value={item.id} /><input type="hidden" name="command" value="REQUEST_REVISION" />
                        <label>One included revision request<textarea name="revisionText" required maxLength={2000} rows={4} /></label>
                        <button type="submit">Request one revision</button>
                      </form>
                    </div>
                  </>}
                  {item.writingWorkflow?.state === "REVISION_REQUESTED" && <><p>Your revision request was sent. We’re preparing the final draft.</p><h4>First draft</h4><pre>{item.writingWorkflow.firstDraftText}</pre><p><strong>Your request:</strong> {item.writingWorkflow.revisionRequestText}</p></>}
                  {item.writingWorkflow?.state === "FINAL_DRAFT_READY" && <>
                    <p>Approving completes the writing service. If you decline, the undelivered final writing stage is credited to your organization wallet and the placement waits for your article.</p><pre>{item.writingWorkflow.finalDraftText}</pre>
                    <div className={styles.writingActions}>
                      <form action={updateCustomerWritingAction}>
                        <input type="hidden" name="organizationId" value={organizationId} /><input type="hidden" name="itemId" value={item.id} /><input type="hidden" name="command" value="APPROVE" />
                        <button type="submit">Approve final draft</button>
                      </form>
                      <form action={updateCustomerWritingAction}>
                        <input type="hidden" name="organizationId" value={organizationId} /><input type="hidden" name="itemId" value={item.id} /><input type="hidden" name="command" value="DECLINE_FINAL" />
                        <button type="submit">Stop writing and submit my own article</button>
                      </form>
                    </div>
                  </>}
                  {item.writingWorkflow?.state === "CUSTOMER_DECLINED_FINAL" && <p>Writing has stopped. {BigInt(item.writingWorkflow.writingRefundMinor) > 0n ? `${dollars(item.writingWorkflow.writingRefundMinor)} was credited to your organization wallet for the undelivered final writing stage.` : "There was no final-stage amount to credit."} Your placement is waiting for your article to be reviewed.</p>}
                  {(item.writingWorkflow?.state === "APPROVED_FIRST" || item.writingWorkflow?.state === "APPROVED_FINAL") && <><p>Article approved. GPHKM can now prepare the placement instructions.</p><pre>{item.writingWorkflow.approvedArticleText}</pre></>}
                </div>
              </details>}

              {!canManagePlacement && item.writingSelected && item.writingWorkflow?.approvedArticleText && <details className={styles.writingPanel} id={`writing-${item.id}`}>
                <summary>Approved article from GPHKM Writing</summary>
                <div className={styles.detailsBody}>
                  <p>This is the article approved for your placement.</p>
                  <pre>{item.writingWorkflow.approvedArticleText}</pre>
                </div>
              </details>}

              {canManagePlacement && (offersByItem.get(item.id) ?? []).map((offer) => <EquivalentOfferCard key={offer.id} offer={offer} organizationId={organizationId} />)}

              {!canManagePlacement && <OrderItemCancellationHistory history={item.cancellationHistory ?? []} />}
              {canManagePlacement && <details className={styles.moreActions}>
                <summary>Change or cancel this placement</summary>
                <div className={styles.detailsBody}>
                  <OrderItemCancellationForm organizationId={organizationId} itemId={item.id} />
                  {pendingConsent?.purpose !== "RECIPIENT_RECONSENT" && <ContentChangeForm organizationId={organizationId} itemId={item.id} canAct={order.isOrderer} writingSelected={item.writingSelected} writingStopped={item.writingWorkflow?.state === "CUSTOMER_DECLINED_FINAL"}
                    targetUrl={latestConsented?.targetUrl ?? item.targetUrl} anchorText={latestConsented?.anchorText ?? item.anchorText}
                    articleText={latestConsented?.articleText ?? item.articleText} canRequest={canRequestChange} approvedChange={pendingConsent} />}
                </div>
              </details>}
            </section>;
          })}
        </div>
      </article>)}
    </div>}

    {orders.length > 0 && totalPages > 1 && <nav className={styles.ordersPagination} aria-label="Order pages">
      {page > 1 ? <Link href={pageHref(page - 1)}>← Newer orders</Link> : <span />}
      <span>Page {page} of {totalPages}</span>
      {page < totalPages ? <Link href={pageHref(page + 1)}>Older orders →</Link> : <span />}
    </nav>}
  </div>;
}
