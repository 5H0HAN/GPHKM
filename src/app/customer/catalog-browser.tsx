"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import styles from "./customer.module.css";
import type { CustomerListing } from "@/modules/catalog/domain";
import { LISTING_COUNTRIES, countryName } from "@/modules/catalog/countries";
import { CHECKOUT_DISCLOSURES } from "@/modules/orders/checkout";
import { CUSTOMER_CONTENT_POLICY } from "@/modules/orders/content-policy";
import { RichArticleEditor } from "@/components/rich-article-editor";
import { RichArticleView } from "@/components/rich-article-view";
import { normalizeRichArticle, richArticleHasText } from "@/modules/orders/rich-article";
import { validateCustomerCartDraft } from "@/modules/orders/cart";
import { canApplyCartHydration, resolveCatalogStep, type CatalogStep, type CatalogViewIntent } from "@/modules/orders/catalog-navigation";
import {
  CUSTOMER_CATALOG_PAGE_SIZES,
  CUSTOMER_CATALOG_SORTS,
  customerCatalogPageSize,
  customerCatalogSort,
  type CustomerCatalogLayout,
  type CustomerCatalogSort,
} from "@/modules/catalog/customer-query";

type ItemDraft = {
  targetUrl: string;
  anchorText: string;
  instructions: string;
  articleText: string;
  writingBrief: string;
  useWriting: boolean;
};
type SelectedItem = { listing?: CustomerListing; listingRevision: number; version: number; generationId: string | null; draft: ItemDraft; unavailable?: boolean };
type SelectedItems = Record<string, SelectedItem>;
type SessionCartDraft = { listingRevision: number; baseVersion: number; baseGenerationId: string | null; baseDraft: ItemDraft; inFlightDraft?: ItemDraft; draft: ItemDraft };

const emptyDraft = (): ItemDraft => ({ targetUrl: "", anchorText: "", instructions: "", articleText: "", writingBrief: "", useWriting: false });
const cartDraftStorageKey = (organizationId: string, listingId: string) => `gphkm:customer-cart-draft:${organizationId}:${listingId}`;
const cartStepStorageKey = (organizationId: string) => `gphkm:customer-cart-step:${organizationId}`;
function validateRecoverableDraft(value: unknown): ItemDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid local cart recovery");
  const input = value as Record<string, unknown>;
  const targetUrl = input.targetUrl ?? "";
  if (typeof targetUrl !== "string" || targetUrl.length > 2048 || /[\u0000-\u001f\u007f]/.test(targetUrl)) throw new Error("Invalid local cart recovery");
  return { ...validateCustomerCartDraft({ ...input, targetUrl: "" }), targetUrl };
}
function readSessionCartDraft(organizationId: string, listingId: string): SessionCartDraft | null {
  try {
    const value = sessionStorage.getItem(cartDraftStorageKey(organizationId, listingId));
    if (!value) return null;
    const parsed = JSON.parse(value) as Partial<SessionCartDraft>;
    if (!Number.isSafeInteger(parsed.baseVersion) || Number(parsed.baseVersion) < 0 ||
      (parsed.baseGenerationId !== null && typeof parsed.baseGenerationId !== "string")) return null;
    return {
      listingRevision: Number.isSafeInteger(parsed.listingRevision) && Number(parsed.listingRevision) > 0 ? Number(parsed.listingRevision) : 0,
      baseVersion: Number(parsed.baseVersion),
      baseGenerationId: parsed.baseGenerationId ?? null,
      baseDraft: validateRecoverableDraft(parsed.baseDraft),
      ...(parsed.inFlightDraft ? { inFlightDraft: validateRecoverableDraft(parsed.inFlightDraft) } : {}),
      draft: validateRecoverableDraft(parsed.draft),
    };
  } catch { return null; }
}
function readUnconfirmedSessionCartDrafts(organizationId: string, listings: CustomerListing[]): Array<{ listing: CustomerListing; saved: SessionCartDraft }> {
  try {
    const prefix = `gphkm:customer-cart-draft:${organizationId}:`;
    const byId = new Map(listings.map((listing) => [listing.id, listing]));
    const recovered: Array<{ listing: CustomerListing; saved: SessionCartDraft }> = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const listing = byId.get(key.slice(prefix.length));
      if (!listing) continue;
      const saved = readSessionCartDraft(organizationId, listing.id);
      if (saved?.baseVersion === 0 && saved.baseGenerationId === null) recovered.push({ listing, saved });
    }
    return recovered;
  } catch { return []; }
}
function readSessionCartDraftListingIds(organizationId: string): string[] {
  try {
    const prefix = `gphkm:customer-cart-draft:${organizationId}:`;
    const ids: string[] = [];
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) ids.push(key.slice(prefix.length));
    }
    return ids;
  } catch { return []; }
}
function writeSessionCartDraft(organizationId: string, listingId: string, listingRevision: number, draft: ItemDraft, version: number, generationId: string | null, baseDraft: ItemDraft, inFlightDraft?: ItemDraft) {
  try {
    sessionStorage.setItem(cartDraftStorageKey(organizationId, listingId), JSON.stringify({ listingRevision, baseVersion: version, baseGenerationId: generationId, baseDraft, ...(inFlightDraft ? { inFlightDraft } : {}), draft } satisfies SessionCartDraft));
  } catch { /* The server-backed autosave remains the durable source when browser storage is unavailable. */ }
}
function clearSessionCartDraft(organizationId: string, listingId: string) {
  try { sessionStorage.removeItem(cartDraftStorageKey(organizationId, listingId)); } catch { /* Browser storage may be disabled. */ }
}
function clearSessionCartDraftsExcept(organizationId: string, retainedListingIds: Set<string>, knownListingIds: Set<string>) {
  try {
    const prefix = `gphkm:customer-cart-draft:${organizationId}:`;
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) {
        const listingId = key.slice(prefix.length);
        if (knownListingIds.has(listingId) && !retainedListingIds.has(listingId)) sessionStorage.removeItem(key);
      }
    }
  } catch { /* Browser storage may be disabled. */ }
}
function sameCartDraft(left: ItemDraft, right: ItemDraft) { return JSON.stringify(left) === JSON.stringify(right); }
const dollars = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const linkTypeLabel: Record<CustomerListing["linkType"], string> = { DOFOLLOW: "DoFollow", NOFOLLOW: "NoFollow", SPONSORED: "Sponsored", UGC: "UGC" };
const validityLabel: Record<CustomerListing["linkValidity"], string> = { PERMANENT: "Lifetime intent", FIVE_YEARS: "5 years", ONE_YEAR: "1 year", SIX_MONTHS: "6 months", THREE_MONTHS: "3 months" };
const metricProviders: { provider: CustomerListing["metrics"][number]["provider"]; label: string; shortLabel: string }[] = [
  { provider: "OPEN_PAGE_RANK", label: "Open PageRank", shortLabel: "OPR" },
  { provider: "AHREFS_DR", label: "Ahrefs Domain Rating", shortLabel: "Ahrefs DR" },
  { provider: "MOZ_DA", label: "Moz Domain Authority", shortLabel: "Moz DA" },
];

function formatMetric(value: number) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
}

function formatMetricDate(value: string | null) {
  if (!value) return null;
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value));
}

function metricScopeLabel(scope: CustomerListing["metrics"][number]["metricScope"]) {
  return scope === "HOST" ? "Host" : scope === "REGISTERED_DOMAIN" ? "Registered domain" : "Domain";
}

function ListingRequirements({ listing, showOverview = false }: { listing: CustomerListing; showOverview?: boolean }) {
  return <details className="catalogMore">
    <summary>Placement details &amp; requirements</summary>
    <dl className="catalogTerms">
      {showOverview && <>
        <div><dt>Placement term</dt><dd>{validityLabel[listing.linkValidity]}</dd></div>
        <div><dt>Link type</dt><dd>{linkTypeLabel[listing.linkType]}</dd></div>
        <div><dt>Turnaround</dt><dd>About {listing.turnaroundDays} days</dd></div>
        <div><dt>Primary language</dt><dd>{listing.primaryLanguage}</dd></div>
        <div><dt>Traffic</dt><dd>{countryName(listing.countryCode)}</dd></div>
      </>}
      <div><dt>Sports and gaming</dt><dd>{listing.allowsSportsAndGaming ? "Allowed" : "Not allowed"}</dd></div>
      <div><dt>Pharmacy</dt><dd>{listing.allowsPharmacy ? "Allowed" : "Not allowed"}</dd></div>
      <div><dt>Crypto</dt><dd>{listing.allowsCrypto ? "Allowed" : "Not allowed"}</dd></div>
      <div><dt>Foreign-language content</dt><dd>{listing.allowsForeignLanguage ? "Allowed" : "Not allowed"}</dd></div>
      <div><dt>Sponsored marking</dt><dd>{listing.sponsoredContentMarking ? "Required" : "Not required"}</dd></div>
      <div className="catalogTermsWide"><dt>Placement availability</dt><dd>The stated term describes the publisher&apos;s intent and is not a guarantee that the link will remain available. After verified completion, GPHKM does not offer a replacement or refund if it later disappears.</dd></div>
    </dl>
    {listing.buyerRequirements && <div className="catalogRequirements"><h4>Buyer requirements</h4><p>{listing.buyerRequirements}</p></div>}
  </details>;
}

type CatalogFilterProps = {
  search: string; category: string; country: string; language: string; doFollowOnly: boolean;
  pageSize: number; sort: CustomerCatalogSort; layout: CustomerCatalogLayout;
  categories: readonly string[]; languages: readonly string[];
};
type CatalogPageProps = Omit<CatalogFilterProps, "categories" | "languages"> & { page: number; pageCount: number; total: number };
type CatalogNavigationState = Omit<CatalogPageProps, "pageCount" | "total"> & { organizationId: string };

function customerCatalogHref(state: CatalogNavigationState) {
  const params = new URLSearchParams({ organizationId: state.organizationId, view: "marketplace", page: String(state.page), pageSize: String(state.pageSize), sort: state.sort });
  if (state.layout === "cards") params.set("layout", "cards");
  if (state.search) params.set("q", state.search);
  if (state.category) params.set("category", state.category);
  if (state.country) params.set("country", state.country);
  if (state.language) params.set("language", state.language);
  if (state.doFollowOnly) params.set("doFollowOnly", "1");
  return `/customer/catalog?${params.toString()}`;
}

function CatalogBrowseControls({ state, onNavigate }: {
  state: CatalogNavigationState;
  onNavigate: (next: CatalogNavigationState) => void;
}) {
  return <div className="catalogBrowseBar">
    <div className="catalogLayoutSwitch" role="group" aria-label="Listing layout">
      <span>View</span>
      <Link href={customerCatalogHref({ ...state, page: 1, layout: "rows" })} aria-current={state.layout === "rows" ? "page" : undefined}>Rows</Link>
      <Link href={customerCatalogHref({ ...state, page: 1, layout: "cards" })} aria-current={state.layout === "cards" ? "page" : undefined}>Cards</Link>
    </div>
    <label className="catalogBrowseSelect"><span>Sort listings</span><select aria-label="Sort listings" value={state.sort} onChange={(event) => onNavigate({ ...state, page: 1, sort: customerCatalogSort(event.currentTarget.value) })}>
      {CUSTOMER_CATALOG_SORTS.map((value) => <option value={value} key={value}>{value === "price-asc" ? "Price: low to high"
        : value === "price-desc" ? "Price: high to low"
          : value === "title-asc" ? "Website: A to Z"
            : value === "title-desc" ? "Website: Z to A"
              : value === "language-asc" ? "Language: A to Z"
                : value === "language-desc" ? "Language: Z to A"
                  : value === "link-type-asc" ? "Link type: A to Z"
                    : value === "link-type-desc" ? "Link type: Z to A"
                      : value === "turnaround-asc" ? "Turnaround: shortest first" : "Turnaround: longest first"}</option>)}
    </select></label>
    <label className="catalogBrowseSelect"><span>Listings per page</span><select aria-label="Listings per page" value={state.pageSize} onChange={(event) => onNavigate({ ...state, page: 1, pageSize: customerCatalogPageSize(event.currentTarget.value) })}>
      {CUSTOMER_CATALOG_PAGE_SIZES.map((value) => <option value={value} key={value}>{value} rows</option>)}
    </select></label>
  </div>;
}

function CatalogRowDetails({ listing }: { listing: CustomerListing }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [opened, setOpened] = useState(false);
  const expanded = hovered || focused || opened;
  const presentMetrics = metricProviders.flatMap(({ provider, label, shortLabel }) => listing.metrics
    .filter((metric) => metric.provider === provider).map((metric) => ({ metric, label, shortLabel })));
  return <div className="catalogRowDetails"
    onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(true); }}
    onPointerLeave={(event) => { if (event.pointerType === "mouse") setHovered(false); }}
    onFocusCapture={() => setFocused(true)} onBlurCapture={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setFocused(false); setOpened(false); }
    }}>
    <button type="button" className="catalogRowDetailsTrigger" aria-expanded={expanded} aria-controls={`catalog-row-details-${listing.id}`}
      onClick={(event) => {
        if (event.detail > 0 && opened) { setOpened(false); setFocused(false); event.currentTarget.blur(); }
        else setOpened(true);
      }} onKeyDown={(event) => { if (event.key === "Escape") { setOpened(false); setFocused(false); setHovered(false); event.currentTarget.blur(); } }}>
      Details
    </button>
    <div id={`catalog-row-details-${listing.id}`} className="catalogRowDetailsPanel" hidden={!expanded} role="group" aria-label={`Details for ${listing.title}`}>
      <h3>Placement details</h3>
      <p className="catalogRowDescription">{listing.description}</p>
      <ul className="catalogCategories" aria-label="Website categories">{listing.categories.map((category) => <li key={category}>{category}</li>)}</ul>
      <div className="catalogQuickFacts" aria-label="Placement overview">
        <div><span>Primary language</span><strong>{listing.primaryLanguage}</strong></div>
        <div><span>Traffic</span><strong>{countryName(listing.countryCode)}</strong></div>
        <div><span>Link type</span><strong>{linkTypeLabel[listing.linkType]}</strong></div>
        <div><span>Placement term</span><strong>{validityLabel[listing.linkValidity]}</strong></div>
        <div><span>Turnaround</span><strong>About {listing.turnaroundDays} days</strong></div>
      </div>
      <section className="catalogMetrics" aria-label="Approved domain metrics">
        <div className="catalogMetricsHeader"><h3>Domain metrics</h3><span>Source-attributed observations</span></div>
        {presentMetrics.length ? <div className="catalogMetricGrid">{presentMetrics.map(({ metric, label, shortLabel }) => <div className="catalogMetric" key={`${metric.provider}-${metric.metricScope}-${metric.observedOn}-${metric.value}`}>
          <span className="catalogMetricLabel" title={label}>{shortLabel}</span>
          <div className="catalogMetricReading"><strong>{metric.value === null ? "—" : formatMetric(metric.value)}</strong>
            <small>{metricScopeLabel(metric.metricScope)}{formatMetricDate(metric.observedOn) ? ` · ${formatMetricDate(metric.observedOn)}` : ""}</small>
            {metric.attributionText && <span>{metric.attributionText}</span>}
          </div>
        </div>)}</div> : <p className="catalogNoMetrics">No approved domain metrics are available for this listing yet.</p>}
      </section>
      <section className="catalogTrendUnavailable" aria-label="Traffic trend">
        <h4>Traffic trend</h4><p>No approved traffic history is available for this listing yet.</p>
      </section>
      <ListingRequirements listing={listing} showOverview />
    </div>
  </div>;
}

function CatalogListingRow({ listing, item, stale, disabled, cartBusy, onToggle, onReviewCurrent }: {
  listing: CustomerListing; item: ItemDraft | undefined; stale: boolean; disabled: boolean; cartBusy: boolean;
  onToggle: (checked: boolean) => void; onReviewCurrent: () => void;
}) {
  const presentMetrics = metricProviders.flatMap(({ provider, shortLabel }) => listing.metrics.filter((metric) => metric.provider === provider).map((metric) => ({ metric, shortLabel })));
  return <article className={`catalogRow${item ? " catalogRowSelected" : ""}`}>
    <div className="catalogRowMain">
      <div className="catalogRowSelectPrice">
        <label className="catalogSelect"><input type="checkbox" checked={Boolean(item)} disabled={disabled} onChange={(event) => onToggle(event.currentTarget.checked)} aria-label={`${item ? "Remove" : "Add"} ${listing.title} ${item ? "from" : "to"} order`} /><span>{item ? "In your order" : "Add to order"}</span></label>
        <div className="catalogPrice"><strong>{dollars(listing.retailPriceCents)}</strong><span>per placement</span></div>
      </div>
      <div className="catalogRowWebsite"><h2>{listing.title}</h2>{listing.websiteUrl
        ? <a className="catalogSite" href={listing.websiteUrl} target="_blank" rel="noopener noreferrer">{new URL(listing.websiteUrl).hostname}<span aria-hidden="true">↗</span></a>
        : <span className="catalogHiddenSite">Website address hidden · revealed after a qualifying wallet recharge</span>}</div>
      <div className="catalogRowPlacement"><span>Placement</span><strong>{linkTypeLabel[listing.linkType]} · {validityLabel[listing.linkValidity]}</strong><small>About {listing.turnaroundDays} days</small></div>
      <div className="catalogRowLocale"><span>Primary language</span><strong>{listing.primaryLanguage}</strong><span>Traffic</span><strong>{countryName(listing.countryCode)}</strong><ul className="catalogRowCategories" aria-label="Website categories">{listing.categories.slice(0, 2).map((category) => <li key={category}>{category}</li>)}{listing.categories.length > 2 && <li>+{listing.categories.length - 2} more</li>}</ul></div>
      <div className="catalogRowMetrics"><span>Approved metrics</span>{presentMetrics.length ? <div>{presentMetrics.slice(0, 3).map(({ metric, shortLabel }) => <span className="catalogRowMetric" key={`${metric.provider}-${metric.metricScope}-${metric.observedOn}`}><strong>{shortLabel}</strong> {metric.value === null ? "—" : formatMetric(metric.value)} <small>{metricScopeLabel(metric.metricScope)}</small></span>)}</div> : <small>Not available</small>}</div>
      <CatalogRowDetails listing={listing} />
    </div>
    {stale && <div className="catalogCartChanged" role="status"><span>This listing’s price or terms changed since it was added.</span><button type="button" disabled={cartBusy} onClick={onReviewCurrent}>Review and accept current terms</button></div>}
  </article>;
}

export function CatalogBrowser({ organizationId, listings, filterProps, pageProps, viewIntent }: {
  organizationId: string; listings: CustomerListing[]; filterProps: CatalogFilterProps; pageProps: CatalogPageProps; viewIntent: CatalogViewIntent;
}) {
  const router = useRouter();
  const [stepForOrganization, setStepForOrganization] = useState<{ organizationId: string; step: CatalogStep }>({ organizationId, step: "browse" });
  const setStep = useCallback((nextStep: "browse" | "details" | "review") => {
    setStepForOrganization({ organizationId, step: nextStep });
    try { sessionStorage.setItem(cartStepStorageKey(organizationId), nextStep); } catch { /* The server cart still preserves the placement details. */ }
    const url = new URL(window.location.href);
    if (url.searchParams.has("view")) {
      url.searchParams.delete("view");
      router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }
  }, [organizationId, router]);
  const [selectedForOrganization, setSelectedForOrganization] = useState<{ organizationId: string; items: SelectedItems }>({ organizationId, items: {} });
  const selected = useMemo(() => selectedForOrganization.organizationId === organizationId ? selectedForOrganization.items : {}, [organizationId, selectedForOrganization]);
  const setSelected = useCallback((action: SelectedItems | ((current: SelectedItems) => SelectedItems)) => {
    setSelectedForOrganization((current) => ({
      organizationId,
      items: typeof action === "function"
        ? action(current.organizationId === organizationId ? current.items : {})
        : action,
    }));
  }, [organizationId]);
  const [cartLoadedOrganization, setCartLoadedOrganization] = useState<string | null>(null);
  const cartLoaded = cartLoadedOrganization === organizationId;
  const cartLoadedRef = useRef(cartLoaded);
  useLayoutEffect(() => { cartLoadedRef.current = cartLoaded; }, [cartLoaded]);
  const [cartErrorState, setCartErrorState] = useState({ organizationId, message: "" });
  const cartError = cartErrorState.organizationId === organizationId ? cartErrorState.message : "";
  const setCartError = useCallback((message: string) => { setCartErrorState({ organizationId, message }); }, [organizationId]);
  const [cartSaveState, setCartSaveState] = useState<"saved" | "saving">("saved");
  const [cartBusy, setCartBusy] = useState(false);
  const [invalidArticleIds, setInvalidArticleIds] = useState<Set<string>>(() => new Set());
  const [recoveryConflictIds, setRecoveryConflictIds] = useState<string[]>([]);
  const recoveryConflictIdsRef = useRef(new Set<string>());
  const [sharedArticleValid, setSharedArticleValid] = useState(true);
  const [confirmClearCart, setConfirmClearCart] = useState(false);
  const [sharedDetails, setSharedDetails] = useState({ targetUrl: "", anchorText: "", instructions: "", articleText: "", writingBrief: "" });
  function updateSharedDetail(field: keyof typeof sharedDetails, value: string) {
    setSharedDetails(current => ({ ...current, [field]: value }));
  }
  const [consent, setConsent] = useState(false);
  const [policyAccepted, setPolicyAccepted] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [disclosuresOutdated, setDisclosuresOutdated] = useState(false);
  const idempotencyKeyRef = useRef("");
  const errorRef = useRef<HTMLParagraphElement>(null);
  const clearCartTriggerRef = useRef<HTMLButtonElement>(null);
  const clearCartCancelRef = useRef<HTMLButtonElement>(null);
  const outdatedDisclosureRef = useRef<HTMLDivElement>(null);
  const catalogFlowHeadingRef = useRef<HTMLHeadingElement>(null);
  const selectedRef = useRef(selected);
  useLayoutEffect(() => { selectedRef.current = selected; }, [selected]);
  const cartVersionsRef = useRef<Record<string, { version: number; generationId: string | null }>>({});
  const cartPersistedDraftsRef = useRef<Record<string, ItemDraft>>({});
  const cartTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const cartSavingRef = useRef(new Map<string, Promise<void>>());
  const cartSavingDraftsRef = useRef(new Map<string, ItemDraft>());
  const cartDraftRevisionRef = useRef(0);
  const cartDirtyRef = useRef(new Set<string>());
  const cartSaveErrorRef = useRef("");
  const flushCartItemRef = useRef<(listingId: string) => Promise<void>>(async () => undefined);
  const scheduleCartSaveRef = useRef<(listingId: string) => void>(() => undefined);
  const preservePendingDrafts = useCallback(() => {
    for (const listingId of new Set([...cartDirtyRef.current, ...cartSavingRef.current.keys()])) {
      const item = selectedRef.current[listingId];
      if (!item) continue;
      const token = cartVersionsRef.current[listingId] ?? { version: item.version, generationId: item.generationId };
      writeSessionCartDraft(organizationId, listingId, item.listingRevision, item.draft, token.version, token.generationId, cartPersistedDraftsRef.current[listingId] ?? item.draft, cartSavingDraftsRef.current.get(listingId));
    }
  }, [organizationId]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  useLayoutEffect(() => { if (confirmClearCart) clearCartCancelRef.current?.focus(); }, [confirmClearCart]);
  useEffect(() => { if (disclosuresOutdated) outdatedDisclosureRef.current?.focus(); }, [disclosuresOutdated]);
  const selectedListings = Object.values(selected).flatMap((item) => item.listing ? [item.listing] : []);
  const selectedCount = Object.keys(selected).length;
  const savedStep = stepForOrganization.organizationId === organizationId ? stepForOrganization.step : "browse";
  const step = resolveCatalogStep({ viewIntent, cartLoaded, selectedCount, savedStep, fallbackStep: savedStep });
  useEffect(() => { if (step !== "browse") catalogFlowHeadingRef.current?.focus(); }, [step]);
  const unavailableItems = Object.entries(selected).filter(([, item]) => !item.listing || item.unavailable);
  const total = selectedListings.reduce((sum, listing) => sum + listing.retailPriceCents + (selected[listing.id].draft.useWriting ? listing.writingPriceCents ?? 0 : 0), 0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const hydrationRevision = cartDraftRevisionRef.current;
    cartSaveErrorRef.current = "";
    cartVersionsRef.current = {};
    void fetch(`/api/customer/cart?organizationId=${encodeURIComponent(organizationId)}`, {
      credentials: "same-origin", cache: "no-store", signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json() as { items?: Array<{
        listingId: string; listingRevision: number; version: number; generationId: string; draft: ItemDraft; listing: CustomerListing | null;
      }>; error?: string };
      if (!response.ok) throw new Error(result.error ?? "The shared cart could not be loaded.");
      if (!active || controller.signal.aborted || (cartLoadedRef.current && !canApplyCartHydration(hydrationRevision, cartDraftRevisionRef.current))) return;
      const recoveryConflicts: string[] = [];
      const recovered = (result.items ?? []).map((item) => {
        const saved = readSessionCartDraft(organizationId, item.listingId);
        const serverDraft = validateCustomerCartDraft(item.draft);
        let draft = serverDraft;
        if (saved && sameCartDraft(saved.draft, serverDraft)) {
          clearSessionCartDraft(organizationId, item.listingId);
        } else if (saved) {
          draft = saved.draft;
          const sameGeneration = saved.baseGenerationId === item.generationId;
          const canReplay = sameGeneration && (saved.baseVersion === item.version || sameCartDraft(saved.baseDraft, serverDraft) || Boolean(saved.inFlightDraft && sameCartDraft(saved.inFlightDraft, serverDraft)));
          if (canReplay) cartDirtyRef.current.add(item.listingId);
          else recoveryConflicts.push(item.listingId);
        }
        return { item, draft };
      });
      const restored: SelectedItems = Object.fromEntries(recovered.map(({ item, draft }) => [item.listingId, {
        listing: item.listing ?? undefined,
        listingRevision: item.listingRevision,
        version: item.version,
        generationId: item.generationId,
        draft,
        unavailable: !item.listing,
      }]));
      const serverListingIds = new Set((result.items ?? []).map((item) => item.listingId));
      const pageListingIds = new Set(listings.map((listing) => listing.id));
      const hasPendingOffPageDraft = readSessionCartDraftListingIds(organizationId).some((listingId) => !serverListingIds.has(listingId) && !pageListingIds.has(listingId));
      const unconfirmedRecoveryDrafts = readUnconfirmedSessionCartDrafts(organizationId, listings);
      for (const { listing, saved } of unconfirmedRecoveryDrafts) {
        if (serverListingIds.has(listing.id)) continue;
        restored[listing.id] = { listing, listingRevision: saved.listingRevision, version: 0, generationId: null, draft: saved.draft };
        cartVersionsRef.current[listing.id] = { version: 0, generationId: null };
        cartPersistedDraftsRef.current[listing.id] = saved.baseDraft;
        cartDirtyRef.current.add(listing.id);
      }
      cartVersionsRef.current = Object.fromEntries((result.items ?? []).map((item) => [item.listingId, {
        version: item.version,
        generationId: item.generationId,
      }]));
      cartPersistedDraftsRef.current = Object.fromEntries((result.items ?? []).map((item) => [item.listingId, validateCustomerCartDraft(item.draft)]));
      for (const { listing, saved } of unconfirmedRecoveryDrafts) {
        if (serverListingIds.has(listing.id)) continue;
        cartVersionsRef.current[listing.id] = { version: saved.baseVersion, generationId: saved.baseGenerationId };
        cartPersistedDraftsRef.current[listing.id] = saved.baseDraft;
      }
      setSelected(restored);
      selectedRef.current = restored;
      recoveryConflictIdsRef.current = new Set(recoveryConflicts);
      setRecoveryConflictIds(recoveryConflicts);
      clearSessionCartDraftsExcept(organizationId, new Set(Object.keys(restored)), pageListingIds);
      const savedStep = (() => {
        try { return sessionStorage.getItem(cartStepStorageKey(organizationId)); } catch { return null; }
      })();
      const nextStep = resolveCatalogStep({
        viewIntent: null,
        cartLoaded: true,
        selectedCount: Object.keys(restored).length,
        savedStep: savedStep === "details" || savedStep === "review" ? savedStep : "browse",
      });
      setStepForOrganization({ organizationId, step: nextStep });
      if (nextStep === "browse") {
        if (!hasPendingOffPageDraft) {
          try { sessionStorage.removeItem(cartStepStorageKey(organizationId)); } catch { /* Browser storage may be disabled. */ }
        }
      } else {
        try { sessionStorage.setItem(cartStepStorageKey(organizationId), nextStep); } catch { /* The server cart still preserves the placement details. */ }
      }
      if (recoveryConflicts.length) {
        const message = "A placement changed in another tab. Your latest local edit is restored; review it and choose whether to save it over the shared version.";
        cartSaveErrorRef.current = message;
        setCartError(message);
      } else {
        setCartError("");
        for (const listingId of cartDirtyRef.current) {
          queueMicrotask(() => { void flushCartItemRef.current(listingId); });
        }
      }
      setCartLoadedOrganization(organizationId);
      setCartSaveState(cartDirtyRef.current.size && !cartSaveErrorRef.current ? "saving" : "saved");
    }).catch((caught) => {
      if (!active || controller.signal.aborted) return;
      const message = caught instanceof Error ? caught.message : "The shared cart could not be loaded.";
      cartSaveErrorRef.current = message;
      setCartError(message);
    });
    return () => { active = false; controller.abort(); };
  }, [organizationId, listings, setCartError, setSelected, setStep]);

  function notifyCartUpdated() {
    window.dispatchEvent(new Event("gphkm:customer-cart-updated"));
  }

  function scheduleCartSave(listingId: string) {
    if (cartBusy) return;
    if (recoveryConflictIdsRef.current.has(listingId)) return;
    cartDraftRevisionRef.current += 1;
    cartDirtyRef.current.add(listingId);
    cartSaveErrorRef.current = "";
    setCartError("");
    const currentTimer = cartTimersRef.current.get(listingId);
    if (currentTimer) clearTimeout(currentTimer);
    setCartSaveState("saving");
    const timer = setTimeout(() => { cartTimersRef.current.delete(listingId); void flushCartItem(listingId); }, 450);
    cartTimersRef.current.set(listingId, timer);
  }

  async function flushCartItem(listingId: string): Promise<void> {
    if (recoveryConflictIdsRef.current.has(listingId)) return;
    const pending = cartSavingRef.current.get(listingId);
    if (pending) {
      await pending;
      return;
    }
    if (!cartDirtyRef.current.has(listingId)) return;
    cartDirtyRef.current.delete(listingId);
    const item = selectedRef.current[listingId];
    if (!item?.listing) return;
    const token = cartVersionsRef.current[listingId] ?? { version: item.version, generationId: item.generationId };
    cartSavingDraftsRef.current.set(listingId, item.draft);
    writeSessionCartDraft(organizationId, listingId, item.listingRevision, item.draft, token.version, token.generationId, cartPersistedDraftsRef.current[listingId] ?? item.draft, item.draft);
    const saving = (async () => {
      const response = await fetch("/api/customer/cart", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId,
          action: "save",
          listingId,
          listingRevision: item.listingRevision,
          version: token.version,
          generationId: token.generationId,
          draft: item.draft,
        }),
      });
      const result = await response.json() as { version?: number; generationId?: string; error?: string };
      if (!response.ok || !Number.isSafeInteger(result.version) || typeof result.generationId !== "string") {
        throw new Error(result.error ?? "Cart details could not be saved.");
      }
      cartVersionsRef.current[listingId] = { version: result.version!, generationId: result.generationId };
      cartPersistedDraftsRef.current[listingId] = item.draft;
      if (sameCartDraft(readSessionCartDraft(organizationId, listingId)?.draft ?? item.draft, item.draft)) clearSessionCartDraft(organizationId, listingId);
      setSelected((current) => current[listingId]
        ? { ...current, [listingId]: { ...current[listingId], version: result.version!, generationId: result.generationId! } }
        : current);
      notifyCartUpdated();
    })();
    cartSavingRef.current.set(listingId, saving);
    try {
      await saving;
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Cart details could not be saved.";
      cartSaveErrorRef.current = message;
      cartDirtyRef.current.add(listingId);
      setCartError(message);
    } finally {
      cartSavingRef.current.delete(listingId);
      cartSavingDraftsRef.current.delete(listingId);
      setCartSaveState(cartSavingRef.current.size || cartDirtyRef.current.size && !cartSaveErrorRef.current ? "saving" : "saved");
      if (cartDirtyRef.current.has(listingId) && !cartSaveErrorRef.current && !cartTimersRef.current.has(listingId)) {
        const timer = setTimeout(() => { cartTimersRef.current.delete(listingId); void flushCartItem(listingId); }, 0);
        cartTimersRef.current.set(listingId, timer);
      }
    }
  }

  function flushCartItemNow(listingId: string) {
    const timer = cartTimersRef.current.get(listingId);
    if (timer) clearTimeout(timer);
    cartTimersRef.current.delete(listingId);
    void flushCartItem(listingId);
  }

  useEffect(() => {
    flushCartItemRef.current = flushCartItem;
    scheduleCartSaveRef.current = scheduleCartSave;
  });
  useEffect(() => {
    let active = true;
    const handleSharedCartUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ action?: string; organizationId?: string; listingId?: string }>).detail;
      if (detail?.action !== "remove" || detail.organizationId !== organizationId || typeof detail.listingId !== "string") return;

      const { listingId } = detail;
      const timer = cartTimersRef.current.get(listingId);
      if (timer) clearTimeout(timer);
      cartTimersRef.current.delete(listingId);
      cartDirtyRef.current.delete(listingId);
      recoveryConflictIdsRef.current.delete(listingId);
      setRecoveryConflictIds((current) => current.filter((id) => id !== listingId));
      const pendingSave = cartSavingRef.current.get(listingId);

      void Promise.resolve(pendingSave).catch(() => undefined).then(() => {
        if (!active) return;
        const retryTimer = cartTimersRef.current.get(listingId);
        if (retryTimer) clearTimeout(retryTimer);
        cartTimersRef.current.delete(listingId);
        cartDirtyRef.current.delete(listingId);
        delete cartVersionsRef.current[listingId];
        clearSessionCartDraft(organizationId, listingId);
        cartSaveErrorRef.current = "";
        setCartError("");
        const nextItems = { ...selectedRef.current };
        delete nextItems[listingId];
        selectedRef.current = nextItems;
        setSelected(nextItems);
        setConsent(false);
        setPolicyAccepted(false);
        idempotencyKeyRef.current = "";
        setError("");
        if (Object.keys(nextItems).length === 0) setStep("browse");
        else setStepForOrganization((current) => current.organizationId === organizationId && current.step === "review"
          ? { ...current, step: "details" }
          : current);
        for (const dirtyListingId of cartDirtyRef.current) scheduleCartSaveRef.current(dirtyListingId);
        setCartSaveState(cartDirtyRef.current.size || cartSavingRef.current.size ? "saving" : "saved");
      });
    };

    window.addEventListener("gphkm:customer-cart-updated", handleSharedCartUpdate);
    return () => {
      active = false;
      window.removeEventListener("gphkm:customer-cart-updated", handleSharedCartUpdate);
    };
  }, [organizationId, setCartError, setSelected, setStep]);
  useEffect(() => () => {
    preservePendingDrafts();
    for (const timer of cartTimersRef.current.values()) clearTimeout(timer);
    cartTimersRef.current.clear();
    for (const listingId of cartDirtyRef.current) void flushCartItemRef.current(listingId);
  }, [organizationId, preservePendingDrafts]);
  useEffect(() => {
    const warnBeforeLeavingUnsavedCart = (event: BeforeUnloadEvent) => {
      if (!cartDirtyRef.current.size && !cartSavingRef.current.size) return;
      preservePendingDrafts();
      event.preventDefault();
      event.returnValue = "";
    };
    const preserveOnHide = () => { if (document.visibilityState === "hidden") preservePendingDrafts(); };
    window.addEventListener("beforeunload", warnBeforeLeavingUnsavedCart);
    document.addEventListener("visibilitychange", preserveOnHide);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeLeavingUnsavedCart);
      document.removeEventListener("visibilitychange", preserveOnHide);
    };
  }, [organizationId, preservePendingDrafts]);

  async function flushAllCartItems() {
    if (recoveryConflictIdsRef.current.size) throw new Error("Choose which saved version to keep before continuing.");
    const listingIds = Object.keys(selectedRef.current);
    for (const timer of cartTimersRef.current.values()) clearTimeout(timer);
    cartTimersRef.current.clear();
    await Promise.all(listingIds.map(async (listingId) => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const pending = cartSavingRef.current.get(listingId);
        if (pending) await pending;
        if (cartDirtyRef.current.has(listingId)) await flushCartItem(listingId);
        if (cartSaveErrorRef.current) break;
        if (!cartSavingRef.current.has(listingId) && !cartDirtyRef.current.has(listingId)) break;
      }
    }));
    if (cartSaveErrorRef.current) throw new Error(cartSaveErrorRef.current);
  }

  async function saveRecoveredDrafts() {
    const resolving = [...recoveryConflictIdsRef.current];
    for (const listingId of resolving) cartDirtyRef.current.add(listingId);
    recoveryConflictIdsRef.current.clear();
    setRecoveryConflictIds([]);
    cartSaveErrorRef.current = "";
    setCartError("");
    setCartSaveState("saving");
    try {
      await flushAllCartItems();
    } catch (caught) {
      recoveryConflictIdsRef.current = new Set(resolving);
      setRecoveryConflictIds(resolving);
      setCartError(caught instanceof Error ? caught.message : "The restored edits could not be saved.");
    }
  }

  function selectSharedCartVersions() {
    const next = { ...selectedRef.current };
    const resolvedListingIds = [...recoveryConflictIdsRef.current];
    for (const listingId of recoveryConflictIds) {
      const item = next[listingId];
      if (!item) continue;
      next[listingId] = { ...item, draft: cartPersistedDraftsRef.current[listingId] ?? item.draft };
      clearSessionCartDraft(organizationId, listingId);
    }
    selectedRef.current = next;
    setSelected(next);
    recoveryConflictIdsRef.current.clear();
    setRecoveryConflictIds([]);
    setInvalidArticleIds((current) => {
      const updated = new Set(current);
      for (const listingId of resolvedListingIds) updated.delete(listingId);
      return updated;
    });
    cartSaveErrorRef.current = "";
    setCartError("");
    if (cartDirtyRef.current.size) {
      setCartSaveState("saving");
      void flushAllCartItems().catch((caught) => setCartError(caught instanceof Error ? caught.message : "The saved placement details could not be synced."));
    } else setCartSaveState("saved");
  }

  async function sendCartAction(body: Record<string, unknown>) {
    const response = await fetch("/api/customer/cart", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId, ...body }),
    });
    const result = await response.json() as { error?: string };
    if (!response.ok) throw new Error(result.error ?? "The shared cart could not be updated.");
    return result;
  }

  function change(listingId: string, field: keyof ItemDraft, value: string | boolean) {
    if (cartBusy || !cartLoaded) return;
    idempotencyKeyRef.current = "";
    const current = selectedRef.current[listingId];
    if (current) {
      const draft = { ...current.draft, [field]: value } as ItemDraft;
      selectedRef.current = { ...selectedRef.current, [listingId]: { ...current, draft } };
      const token = cartVersionsRef.current[listingId] ?? { version: current.version, generationId: current.generationId };
      writeSessionCartDraft(organizationId, listingId, current.listingRevision, draft, token.version, token.generationId, cartPersistedDraftsRef.current[listingId] ?? current.draft, cartSavingDraftsRef.current.get(listingId));
    }
    setSelected((current) => ({ ...current, [listingId]: { ...current[listingId], draft: { ...current[listingId].draft, [field]: value } } }));
    scheduleCartSave(listingId);
  }

  function setArticleValidity(listingId: string, valid: boolean) {
    setInvalidArticleIds((current) => {
      const next = new Set(current);
      if (valid) next.delete(listingId); else next.add(listingId);
      return next;
    });
  }

  function toggle(listingId: string, checked: boolean) {
    if (cartBusy || !cartLoaded) return;
    idempotencyKeyRef.current = "";
    setError("");
    if (checked && !selected[listingId] && Object.keys(selected).length >= 25) {
      setError("An order can include up to 25 different listings.");
      return;
    }
    if (!checked) { void removeSelected(listingId); return; }
    const listing = listings.find((item) => item.id === listingId);
    if (!listing) return;
    const initialDraft = emptyDraft();
    const nextSelected = { ...selectedRef.current, [listingId]: { listing, listingRevision: listing.revision, version: 0, generationId: null, draft: initialDraft } };
    selectedRef.current = nextSelected;
    cartPersistedDraftsRef.current[listingId] = initialDraft;
    writeSessionCartDraft(organizationId, listingId, listing.revision, initialDraft, 0, null, initialDraft);
    setSelected(nextSelected);
    cartVersionsRef.current[listingId] = { version: 0, generationId: null };
    scheduleCartSave(listingId);
    flushCartItemNow(listingId);
  }

  async function removeSelected(listingId: string) {
    if (cartBusy || !cartLoaded) return;
    cartDraftRevisionRef.current += 1;
    idempotencyKeyRef.current = "";
    setError("");
    setCartBusy(true);
    const hadUnsavedDraft = cartDirtyRef.current.has(listingId);
    const timer = cartTimersRef.current.get(listingId);
    if (timer) clearTimeout(timer);
    cartTimersRef.current.delete(listingId);
    cartDirtyRef.current.delete(listingId);
    try {
      await cartSavingRef.current.get(listingId)?.catch(() => undefined);
      const token = cartVersionsRef.current[listingId] ?? {
        version: selectedRef.current[listingId]?.version ?? 0,
        generationId: selectedRef.current[listingId]?.generationId ?? null,
      };
      await sendCartAction({ action: "remove", listingId, ...token });
      clearSessionCartDraft(organizationId, listingId);
      recoveryConflictIdsRef.current.delete(listingId);
      cartDirtyRef.current.delete(listingId);
      cartVersionsRef.current = Object.fromEntries(Object.entries(cartVersionsRef.current).filter(([id]) => id !== listingId));
      delete cartPersistedDraftsRef.current[listingId];
      setRecoveryConflictIds((current) => current.filter((id) => id !== listingId));
      setArticleValidity(listingId, true);
      setSelected((current) => {
        const next = { ...current };
        delete next[listingId];
        return next;
      });
      if (Object.keys(selectedRef.current).length <= 1) setStep("browse");
      setCartError("");
      cartSaveErrorRef.current = "";
      notifyCartUpdated();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "This placement could not be removed.";
      if (hadUnsavedDraft || cartDirtyRef.current.has(listingId)) {
        cartDirtyRef.current.add(listingId);
        setCartSaveState("saving");
        const retryTimer = setTimeout(() => {
          cartTimersRef.current.delete(listingId);
          void flushCartItem(listingId);
        }, 450);
        cartTimersRef.current.set(listingId, retryTimer);
      }
      setCartError(message);
      cartSaveErrorRef.current = message;
    } finally {
      setCartBusy(false);
    }
  }

  async function clearCart() {
    if (cartBusy || !cartLoaded) return;
    cartDraftRevisionRef.current += 1;
    setCartBusy(true);
    for (const timer of cartTimersRef.current.values()) clearTimeout(timer);
    cartTimersRef.current.clear();
    cartDirtyRef.current.clear();
    try {
      await Promise.all([...cartSavingRef.current.values()].map((pending) => pending.catch(() => undefined)));
      await sendCartAction({ action: "clear" });
      for (const listingId of Object.keys(selectedRef.current)) clearSessionCartDraft(organizationId, listingId);
      cartPersistedDraftsRef.current = {};
      setInvalidArticleIds(new Set());
      recoveryConflictIdsRef.current.clear();
      setRecoveryConflictIds([]);
      try { sessionStorage.removeItem(cartStepStorageKey(organizationId)); } catch { /* Browser storage may be disabled. */ }
      cartVersionsRef.current = {};
      setSelected({});
      setStep("browse");
      setConfirmClearCart(false);
      setCartError("");
      cartSaveErrorRef.current = "";
      notifyCartUpdated();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "The shared cart could not be cleared.";
      setCartError(message);
      cartSaveErrorRef.current = message;
      for (const listingId of Object.keys(selectedRef.current)) cartDirtyRef.current.add(listingId);
    } finally {
      setCartBusy(false);
      if (cartSaveErrorRef.current) {
        for (const listingId of Object.keys(selectedRef.current)) scheduleCartSave(listingId);
      }
    }
  }

  function copySharedDetails() {
    if (cartBusy) return;
    if (!sharedArticleValid) { setError("Fix the shared article formatting before copying it to placements."); return; }
    idempotencyKeyRef.current = "";
    const next = { ...selectedRef.current };
    for (const listing of selectedListings) {
      const selectedItem = next[listing.id];
      if (!selectedItem) continue;
      const draft = selectedItem.draft;
      const nextDraft = { ...draft,
        targetUrl: sharedDetails.targetUrl,
        anchorText: sharedDetails.anchorText,
        instructions: sharedDetails.instructions,
        ...(draft.useWriting ? { writingBrief: sharedDetails.writingBrief } : { articleText: sharedDetails.articleText || normalizeRichArticle("", true) }),
      };
      next[listing.id] = { ...selectedItem, draft: nextDraft };
      const token = cartVersionsRef.current[listing.id] ?? { version: selectedItem.version, generationId: selectedItem.generationId };
      writeSessionCartDraft(organizationId, listing.id, selectedItem.listingRevision, nextDraft, token.version, token.generationId, cartPersistedDraftsRef.current[listing.id] ?? draft);
    }
    selectedRef.current = next;
    setSelected(next);
    for (const listing of selectedListings) scheduleCartSave(listing.id);
  }

  function acceptUpdatedListing(listingId: string) {
    const listing = listings.find((item) => item.id === listingId) ?? selectedRef.current[listingId]?.listing;
    if (!listing) return;
    idempotencyKeyRef.current = "";
    setSelected((current) => current[listingId]
      ? { ...current, [listingId]: { ...current[listingId], listing, listingRevision: listing.revision, unavailable: false } }
      : current);
    scheduleCartSave(listingId);
  }

  async function continueToReview() {
    setError("");
    if (recoveryConflictIdsRef.current.size) { setError("Choose which saved version to keep before continuing."); return; }
    if (!selectedListings.length) { setError("Select at least one website to continue."); return; }
    if (Object.values(selected).some((item) => item.unavailable)) {
      setError("Remove unavailable placements before continuing.");
      return;
    }
    if (selectedListings.some((listing) => selected[listing.id].listingRevision !== listing.revision)) {
      setError("A listing’s terms changed. Review the updated details and accept the current terms before continuing.");
      return;
    }
    for (const listing of selectedListings) {
      const item = selected[listing.id].draft;
      if (invalidArticleIds.has(listing.id)) { setError(`Fix the article for “${listing.title}” before reviewing your order.`); return; }
      if (!item.targetUrl.trim() || !item.anchorText.trim() || (item.useWriting ? !item.writingBrief.trim() : !richArticleHasText(item.articleText))) {
        setError(`Complete the destination URL, anchor text, and ${item.useWriting ? "writing brief" : "article"} for “${listing.title}”.`);
        return;
      }
    }
    if (selectedListings.some((listing) => selected[listing.id].draft.useWriting && !listing.writingEnabled)) {
      setError("Turn off Writing for listings where it is no longer available.");
      return;
    }
    try { await flushAllCartItems(); }
    catch (caught) {
      setError(caught instanceof Error ? caught.message : "Placement details could not be saved. Try again.");
      return;
    }
    setConsent(false);
    setPolicyAccepted(false);
    setStep("review");
  }

  async function checkout() {
    if (busy || disclosuresOutdated) return;
    setError("");
    if (!selectedListings.length) { setError("Select at least one website to continue."); return; }
    if (!policyAccepted) { setError("Review and accept the content policy to continue."); return; }
    if (!consent) { setError("Confirm the content rights and publication-partner notice to continue."); return; }
    for (const listing of selectedListings) {
      const item = selected[listing.id].draft;
      if (invalidArticleIds.has(listing.id)) { setError(`Fix the article for “${listing.title}” before placing your order.`); return; }
      if (!item.targetUrl.trim() || !item.anchorText.trim() || (item.useWriting ? !item.writingBrief.trim() : !richArticleHasText(item.articleText))) {
        setError(`Complete the destination URL, anchor text, and ${item.useWriting ? "writing brief" : "article"} for “${listing.title}”.`);
        return;
      }
    }
    setBusy(true);
    idempotencyKeyRef.current ||= window.crypto.randomUUID();
    try {
      await flushAllCartItems();
      const cartVersions = Object.fromEntries(selectedListings.map((listing) => [listing.id, cartVersionsRef.current[listing.id]]));
      if (selectedListings.some((listing) => {
        const token = cartVersions[listing.id];
        return !token || !Number.isSafeInteger(token.version) || token.version < 1 || typeof token.generationId !== "string";
      })) {
        throw new Error("The shared cart is still saving. Try again when it shows Saved.");
      }
      const response = await fetch("/api/customer/orders", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId,
          cartVersions,
          order: {
            idempotencyKey: idempotencyKeyRef.current,
            acceptContentPolicy: policyAccepted,
            disclosureVersions: CHECKOUT_DISCLOSURES,
            items: selectedListings.map((listing) => {
              const item = selected[listing.id].draft;
              return {
                listingId: listing.id,
                expectedRevision: listing.revision,
                targetUrl: item.targetUrl.trim(),
                anchorText: item.anchorText.trim(),
                instructions: item.instructions.trim(),
                ...(item.useWriting ? { useWriting: true, writingBrief: item.writingBrief.trim() } : { articleText: item.articleText.trim() }),
                shareWithPublicationPartner: true,
              };
            }),
          },
        }),
      });
      const result = await response.json().catch(() => null) as { error?: string; code?: string; refreshedListings?: CustomerListing[] } | null;
      if (result?.code === "LISTING_CHANGED" || result?.code === "LISTING_UNAVAILABLE") {
        setConsent(false);
        setPolicyAccepted(false);
        idempotencyKeyRef.current = "";
        if (result.refreshedListings) {
          const refreshed = new Map(result.refreshedListings.map((listing) => [listing.id, listing]));
          setSelected((current) => Object.fromEntries(Object.entries(current).map(([id, item]) => {
            const listing = refreshed.get(id);
            return [id, listing ? {
              ...item,
              listing,
              unavailable: false,
            } : { ...item, unavailable: true }];
          })));
          setStep("details");
        }
        router.refresh();
      }
      if (result?.code === "CHECKOUT_DISCLOSURES_CHANGED") {
        setConsent(false);
        setPolicyAccepted(false);
        setDisclosuresOutdated(true);
      }
      if (!response.ok) throw new Error(result?.error ?? "Order could not be completed.");
      for (const listing of selectedListings) clearSessionCartDraft(organizationId, listing.id);
      try { sessionStorage.removeItem(cartStepStorageKey(organizationId)); } catch { /* Browser storage may be disabled. */ }
      idempotencyKeyRef.current = "";
      notifyCartUpdated();
      router.push(`/customer/orders?organizationId=${encodeURIComponent(organizationId)}&placed=1`);
      router.refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Order could not be completed.";
      setError(message);
      if (/cart has changed/i.test(message)) {
        cartSaveErrorRef.current = message;
        setCartError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  const fields = (listing: CustomerListing) => {
    const item = selected[listing.id]?.draft;
    if (!item) return null;
    return <div className="catalogItemDetails" onBlurCapture={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) flushCartItemNow(listing.id);
    }}>
      <label>Destination URL <span>Required</span><input type="url" required maxLength={2048} value={item.targetUrl} onChange={(event) => change(listing.id, "targetUrl", event.currentTarget.value)} placeholder="https://your-site.com/page" /></label>
      <label>Anchor text <span>Required</span><input required maxLength={200} value={item.anchorText} onChange={(event) => change(listing.id, "anchorText", event.currentTarget.value)} placeholder="Text that should link to your page" /></label>
      {(listing.writingEnabled || item.useWriting) && <label className="catalogWriting"><input type="checkbox" checked={item.useWriting} onChange={(event) => change(listing.id, "useWriting", event.currentTarget.checked)} /> {listing.writingEnabled ? `Add GPHKM Writing · ${dollars(listing.writingPriceCents ?? 0)} · about ${listing.writingTurnaroundDays} days` : "Writing is unavailable for this placement. Turn it off and provide your own article."}</label>}
      {item.useWriting ? <>{listing.writingEnabled && <p className="catalogStageText">Writing has two disclosed stages: first draft {dollars(listing.writingFirstDraftCents ?? 0)} and final draft {dollars(listing.writingFinalDraftCents ?? 0)} after your included revision. Approving the first draft without a revision completes both stages. A delivered stage is earned; only undelivered stages may be credited if a cancellation is approved under the disclosed policy. You review and approve the draft before publication instructions are prepared.</p>}<label>Writing brief <span>Required</span><textarea required maxLength={4000} rows={5} value={item.writingBrief} onChange={(event) => change(listing.id, "writingBrief", event.currentTarget.value)} placeholder="Describe the topic, audience, and points to cover" /></label></>
        : <div className="catalogArticleField"><div className="catalogFieldLabel">Article <span>Required</span></div><RichArticleEditor value={item.articleText} label={`Article for ${listing.title}`} onChange={(value) => change(listing.id, "articleText", value)} onValidityChange={(valid) => setArticleValidity(listing.id, valid)} /></div>}
      <label>Additional publication instructions <span>Optional</span><textarea maxLength={4000} rows={3} value={item.instructions} onChange={(event) => change(listing.id, "instructions", event.currentTarget.value)} placeholder="Anything else needed for this placement" /></label>
    </div>;
  };

  const stepLabel = step === "browse" ? "Choose placements" : step === "details" ? "Add order details" : "Review order";
  return <>
    {step === "browse" && <>
      {!cartLoaded && <p className="catalogCartLoadError" role={cartError ? "alert" : "status"}>
        {cartError ? <>The shared cart could not be loaded. <button type="button" onClick={() => window.location.reload()}>Reload marketplace</button></> : "Loading shared organization cart…"}
      </p>}
      <div className={styles.marketplaceRowsScope}>
      <CatalogFilters organizationId={organizationId} {...filterProps} />
      <CatalogBrowseControls state={{ organizationId, ...pageProps }} onNavigate={(next) => router.push(customerCatalogHref(next), { scroll: false })} />
      <CatalogPagination organizationId={organizationId} {...pageProps} />
      <div className={pageProps.layout === "rows" ? "catalogRows" : "catalogGrid"}>
        {listings.map((listing) => {
          const selectedItem = selected[listing.id];
          const item = selectedItem?.draft;
          if (pageProps.layout === "rows") return <CatalogListingRow key={listing.id} listing={listing} item={item}
            stale={Boolean(selectedItem && selectedItem.listingRevision !== listing.revision)} disabled={!cartLoaded || cartBusy} cartBusy={cartBusy}
            onToggle={(checked) => toggle(listing.id, checked)} onReviewCurrent={() => acceptUpdatedListing(listing.id)} />;
          const presentMetrics = metricProviders.flatMap(({ provider, label, shortLabel }) => listing.metrics.filter((metric) => metric.provider === provider).map((metric) => ({ metric, label, shortLabel })));
          return <article className="catalogCard" key={listing.id}>
            <div className="catalogCardTop"><label className="catalogSelect"><input type="checkbox" checked={Boolean(item)} disabled={!cartLoaded || cartBusy} onChange={(event) => toggle(listing.id, event.currentTarget.checked)} aria-label={`${item ? "Remove" : "Add"} ${listing.title} ${item ? "from" : "to"} order`} /><span>{item ? "In your order" : "Add to order"}</span></label><div className="catalogPrice"><strong>{dollars(listing.retailPriceCents)}</strong><span>per placement</span></div></div>
            {selected[listing.id] && selected[listing.id].listingRevision !== listing.revision && <div className="catalogCartChanged" role="status"><span>This listing’s price or terms changed since it was added.</span><button type="button" disabled={cartBusy} onClick={() => acceptUpdatedListing(listing.id)}>Review and accept current terms</button></div>}
            <div className="catalogIdentity"><span className="catalogDomainMark" aria-hidden="true">{listing.websiteUrl ? new URL(listing.websiteUrl).hostname.slice(0, 1).toUpperCase() : "G"}</span><div className="catalogIdentityText"><h2>{listing.title}</h2>{listing.websiteUrl ? <a className="catalogSite" href={listing.websiteUrl} target="_blank" rel="noreferrer">{new URL(listing.websiteUrl).hostname}<span aria-hidden="true">↗</span></a> : <span className="catalogHiddenSite">Website address hidden · revealed after a qualifying wallet recharge</span>}</div></div>
            <p className="catalogDescription">{listing.description}</p>
            <ul className="catalogCategories" aria-label="Website categories">{listing.categories.map((category) => <li key={category}>{category}</li>)}</ul>
            <div className="catalogQuickFacts" aria-label="Placement overview"><div><span>Primary language</span><strong>{listing.primaryLanguage}</strong></div><div><span>Traffic</span><strong>{countryName(listing.countryCode)}</strong></div><div><span>Link type</span><strong>{linkTypeLabel[listing.linkType]}</strong></div><div><span>Placement term</span><strong>{validityLabel[listing.linkValidity]}</strong></div><div><span>Turnaround</span><strong>About {listing.turnaroundDays} days</strong></div></div>
            <section className="catalogMetrics" aria-label="Approved domain metrics"><div className="catalogMetricsHeader"><h3>Domain metrics</h3><span>Source-attributed observations</span></div>{presentMetrics.length ? <div className="catalogMetricGrid">{presentMetrics.map(({ metric, label, shortLabel }) => <div className="catalogMetric" key={`${metric.provider}-${metric.metricScope}-${metric.observedOn}-${metric.value}`}><span className="catalogMetricLabel" title={label}>{shortLabel}</span><div className="catalogMetricReading"><strong>{metric.value === null ? "—" : formatMetric(metric.value)}</strong><small>{metricScopeLabel(metric.metricScope)}{formatMetricDate(metric.observedOn) ? ` · ${formatMetricDate(metric.observedOn)}` : ""}</small>{metric.attributionText && <span>{metric.attributionText}</span>}</div></div>)}</div> : <p className="catalogNoMetrics">No approved domain metrics are available for this listing yet.</p>}</section>
            <ListingRequirements listing={listing} />
          </article>;
        })}
      </div>
      </div>
      {selectedCount > 0 && <section className="catalogOrderTray" data-clear-confirmation={confirmClearCart ? "true" : "false"} aria-label="Selected placements">
        <div className="catalogCartSummary"><strong>{selectedCount} of 25 placements</strong><span>{dollars(total)} estimated</span></div>
        <p>This cart is shared with your organization. Members can view the saved placement details. Checkout consent is requested only when an order is placed.</p>
        <span className="catalogCartSaveState" role="status">{cartError ? `Cart issue: ${cartError}` : cartSaveState === "saving" ? "Saving shared cart…" : "Shared cart saved"}</span>
        <div className="catalogCartActions">
          <button ref={clearCartTriggerRef} type="button" className="catalogClearCart" aria-expanded={confirmClearCart} aria-controls={confirmClearCart ? "catalog-clear-cart-confirmation" : undefined} disabled={cartBusy} onClick={() => setConfirmClearCart(true)}>Clear cart</button>
          <button type="button" disabled={!cartLoaded || cartBusy} onClick={() => { setError(""); setStep("details"); }}>Add order details <span aria-hidden="true">→</span></button>
        </div>
        {confirmClearCart && <div className="catalogClearCartConfirmation" id="catalog-clear-cart-confirmation" role="group" aria-labelledby="catalog-clear-cart-title" aria-describedby="catalog-clear-cart-description">
          <div className="catalogClearCartCopy">
            <strong id="catalog-clear-cart-title">Clear the shared cart?</strong>
            <p id="catalog-clear-cart-description">{selectedCount === 1
              ? "This removes the placement and its saved details for everyone in your organization."
              : `This removes all ${selectedCount} placements and their saved details for everyone in your organization.`}</p>
          </div>
          <div className="catalogClearCartConfirmationActions">
            <button ref={clearCartCancelRef} type="button" className="catalogClearCartCancel" disabled={cartBusy} onClick={() => { setConfirmClearCart(false); clearCartTriggerRef.current?.focus(); }}>Keep cart</button>
            <button type="button" className="catalogClearCartConfirm" disabled={cartBusy} onClick={() => void clearCart()}>{cartBusy ? "Clearing cart…" : selectedCount === 1 ? "Remove placement" : "Remove all placements"}</button>
          </div>
        </div>}
      </section>}
      {error && <p ref={errorRef} role="alert" tabIndex={-1} className="catalogError">{error}</p>}
    </>}

    {step !== "browse" && <section className="catalogFlow" aria-labelledby="catalog-flow-heading">
      <nav className="catalogStepNav" aria-label="Order progress"><span>1 <span>Choose placements</span></span><span aria-current={step === "details" ? "step" : undefined}>2 <span>Add order details</span></span><span aria-current={step === "review" ? "step" : undefined}>3 <span>Review order</span></span></nav>
      <header className="catalogFlowHeader"><div><p className="catalogFlowCount">{selectedListings.length} placement{selectedListings.length === 1 ? "" : "s"} · {dollars(total)} estimated</p><h2 id="catalog-flow-heading" ref={catalogFlowHeadingRef} tabIndex={-1}>{stepLabel}</h2><p>{step === "details" ? "Add one destination and anchor per placement. Your text stays editable until you place the order." : "Check every placement, the estimated total, and the content-sharing terms before placing the order."}</p></div><button type="button" className="catalogSecondaryButton" disabled={busy} onClick={() => setStep("browse")}>Back to marketplace</button></header>
      {cartError && <p className="catalogError" role="alert">{cartError}</p>}
      {step === "details" && recoveryConflictIds.length > 0 && <div className="catalogCartChanged" role="alert">
        <p>A placement changed in another tab. Your latest local edit is restored. Choose which version to keep.</p>
        <button type="button" disabled={cartBusy || cartSaveState === "saving"} onClick={() => void saveRecoveredDrafts()}>Save my restored edits</button>
        <button type="button" className="catalogSecondaryButton" disabled={cartBusy || cartSaveState === "saving"} onClick={selectSharedCartVersions}>Use shared version</button>
      </div>}
      {step === "details" && !cartError && <p className="catalogCartSaveState" role="status">{cartSaveState === "saving" ? "Saving placement details…" : "Each placement saves its own details automatically."}</p>}
      {disclosuresOutdated && <div ref={outdatedDisclosureRef} role="alert" tabIndex={-1} className="catalogStaleDisclosure">
        <p>Checkout terms changed while this page was open. Your placement details are saved separately and will be restored after reloading. Review the current details and terms before continuing.</p>
        <button type="button" className="catalogSecondaryButton" disabled={busy} onClick={() => window.location.reload()}>Reload current terms</button>
      </div>}
      {step === "details" ? <>
        <details className="catalogCopyDetails"><summary>Copy shared details across selected placements</summary><p>Copy details into each selected item, then review and edit it separately. Article formatting copies to placements using customer-supplied content.</p><div className="catalogSharedGrid"><label>Shared destination URL<input type="url" maxLength={2048} value={sharedDetails.targetUrl} onChange={(event) => updateSharedDetail("targetUrl", event.currentTarget.value)} /></label><label>Shared anchor text<input maxLength={200} value={sharedDetails.anchorText} onChange={(event) => updateSharedDetail("anchorText", event.currentTarget.value)} /></label><label>Shared publication instructions<textarea maxLength={4000} rows={3} value={sharedDetails.instructions} onChange={(event) => updateSharedDetail("instructions", event.currentTarget.value)} /></label><div className="catalogSharedArticle"><span>Shared article</span><RichArticleEditor value={sharedDetails.articleText} label="Shared article" onChange={(value) => updateSharedDetail("articleText", value)} onValidityChange={setSharedArticleValid} /></div><label>Shared writing brief<textarea maxLength={4000} rows={3} value={sharedDetails.writingBrief} onChange={(event) => updateSharedDetail("writingBrief", event.currentTarget.value)} /></label></div><button type="button" className="catalogCopyButton" onClick={copySharedDetails}>Copy into selected placements</button></details>
        {unavailableItems.map(([listingId]) => <article className="catalogOrderItem" key={listingId}><header><span className="catalogItemNumber">Unavailable placement</span><div><h3>This placement is no longer available</h3><p>Its saved details remain in the shared cart until removed.</p><button type="button" className="catalogItemRemove" disabled={cartBusy} onClick={() => void removeSelected(listingId)}>Remove from cart</button></div></header></article>)}
        <div className="catalogOrderItems">{selectedListings.map((listing, index) => <article className="catalogOrderItem" key={listing.id}><header><span className="catalogItemNumber">Placement {index + 1}</span><div><h3>{listing.title}</h3><p>{listing.categories.join(" · ")}</p><button type="button" className="catalogItemRemove" disabled={cartBusy} onClick={() => void removeSelected(listing.id)}>Remove from cart</button></div><strong>{dollars(listing.retailPriceCents + (selected[listing.id].draft.useWriting ? listing.writingPriceCents ?? 0 : 0))}</strong></header>{selected[listing.id].listingRevision !== listing.revision && <div className="catalogCartChanged" role="status"><span>Price or terms changed. Review the current listing details below, then accept them to continue.</span><button type="button" disabled={cartBusy} onClick={() => acceptUpdatedListing(listing.id)}>Accept current listing terms</button></div>}{selected[listing.id].unavailable ? <p>This listing is no longer available. Remove it to continue.</p> : <>
          <ListingRequirements listing={listing} showOverview />
          {fields(listing)}
        </>}</article>)}</div>
        {error && <p ref={errorRef} role="alert" tabIndex={-1} className="catalogError">{error}</p>}
        <div className="catalogFlowActions"><button type="button" className="catalogPrimaryButton" onClick={continueToReview}>Review order <span aria-hidden="true">→</span></button></div>
      </> : <>
      <div className="catalogReviewList">{selectedListings.map((listing) => { const item = selected[listing.id].draft; return <article key={listing.id}><div><h3>{listing.title}</h3><p>{item.useWriting ? "GPHKM Writing" : "Customer-provided article"} · {validityLabel[listing.linkValidity]} placement</p><p className="catalogReviewDestination">Destination: {item.targetUrl}</p><p>Anchor text: {item.anchorText}</p><details className="catalogReviewContent"><summary>Review {item.useWriting ? "writing brief" : "article"}{item.instructions.trim() ? " and instructions" : ""}</summary>{item.useWriting ? <pre>{item.writingBrief}</pre> : <RichArticleView value={item.articleText} />}{item.instructions.trim() && <><strong>Additional publication instructions</strong><pre>{item.instructions}</pre></>}</details></div><strong>{dollars(listing.retailPriceCents + (item.useWriting ? listing.writingPriceCents ?? 0 : 0))}</strong></article>; })}</div>
        <p className="catalogReviewNotice">Estimated total <strong>{dollars(total)}</strong>. Final amount is checked against current listing prices and available wallet funds. A completed placement has no replacement or refund if its link later disappears.</p>
        <section className="catalogPolicy" aria-labelledby="content-policy-heading"><h3 id="content-policy-heading">Content policy &amp; sharing</h3><details><summary>Read the content rules</summary><ul>{CUSTOMER_CONTENT_POLICY.map((rule) => <li key={rule}>{rule}</li>)}</ul><p>These rules work alongside each listing&apos;s requirements.</p></details><label className="catalogConsent"><input type="checkbox" disabled={busy || disclosuresOutdated} checked={policyAccepted} onChange={(event) => { setPolicyAccepted(event.currentTarget.checked); idempotencyKeyRef.current = ""; }} /> I have the rights needed to submit this content and links, and I agree to follow the GPHKM content policy.</label><label className="catalogConsent"><input type="checkbox" disabled={busy || disclosuresOutdated} checked={consent} onChange={(event) => { setConsent(event.currentTarget.checked); idempotencyKeyRef.current = ""; }} /> I understand the approved article or brief, destination URL, anchor text, and necessary instructions will be shared with the publication partner to fulfill each placement.</label></section>
        {error && <p ref={errorRef} role="alert" tabIndex={-1} className="catalogError">{error}</p>}
        <div className="catalogFlowActions catalogReviewActions"><button type="button" className="catalogSecondaryButton" disabled={busy} onClick={() => setStep("details")}>Back to details</button><button type="button" className="catalogPrimaryButton" disabled={busy || disclosuresOutdated} onClick={checkout}>{busy ? "Placing order…" : `Place order · ${dollars(total)}`}</button></div>
      </>}
    </section>}
  </>;
}

export function CatalogFilters({ organizationId, search, category, country, language, doFollowOnly, pageSize, sort, layout, categories, languages }: {
  organizationId: string; search: string; category: string; country: string; language: string; doFollowOnly: boolean;
  pageSize: number; sort: CustomerCatalogSort; layout: CustomerCatalogLayout;
  categories: readonly string[]; languages: readonly string[];
}) {
  const router = useRouter();
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const query = String(data.get("q") ?? "").trim();
    const selectedCategory = String(data.get("category") ?? "");
    const selectedCountry = String(data.get("country") ?? "").trim().toUpperCase();
    const selectedLanguage = String(data.get("language") ?? "");
    const next: CatalogNavigationState = { organizationId, search: query, category: selectedCategory, country: selectedCountry,
      language: selectedLanguage, doFollowOnly: data.get("doFollowOnly") === "on", page: 1, pageSize, sort, layout };
    router.push(customerCatalogHref(next));
  }
  return <form className="catalogFilters" onSubmit={apply}>
    <input type="hidden" name="organizationId" value={organizationId} />
    <label>Search websites<input name="q" maxLength={100} defaultValue={search} placeholder="Name or description" /></label>
    <label>Category<select name="category" defaultValue={category}>
      <option value="">All categories</option>
      {categories.map((value) => <option value={value} key={value}>{value}</option>)}
    </select></label>
    <label>Traffic<select name="country" defaultValue={country}>
      <option value="">All countries</option>
      {country && !LISTING_COUNTRIES.some(({ code }) => code === country.toUpperCase()) && <option value={country}>{countryName(country)}</option>}
      {LISTING_COUNTRIES.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
    </select></label>
    <label>Primary language<select name="language" defaultValue={language}>
      <option value="">All languages</option>
      {languages.map((value) => <option value={value} key={value}>{value}</option>)}
    </select></label>
    <label className="catalogDoFollowFilter"><input type="checkbox" name="doFollowOnly" defaultChecked={doFollowOnly} /> DoFollow only</label>
    <button type="submit">Search</button>
    {(search || category || country || language || doFollowOnly) && <Link href={customerCatalogHref({ organizationId, search: "", category: "", country: "", language: "", doFollowOnly: false, page: 1, pageSize, sort, layout })}>Clear</Link>}
  </form>;
}

export function CatalogPagination({ organizationId, search, category, country, language, doFollowOnly, page, pageCount, total, pageSize, sort, layout }: {
  organizationId: string; search: string; category: string; country: string; language: string; doFollowOnly: boolean;
  page: number; pageCount: number; total: number; pageSize: number; sort: CustomerCatalogSort; layout: CustomerCatalogLayout;
}) {
  const state: CatalogNavigationState = { organizationId, search, category, country, language, doFollowOnly, page, pageSize, sort, layout };
  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(page * pageSize, total);
  return <div className="catalogPaginationWrap">
    <p aria-live="polite">Showing <strong>{rangeStart}–{rangeEnd}</strong> of <strong>{total.toLocaleString("en-US")}</strong> placements</p>
    {pageCount > 1 && <nav className="catalogPagination" aria-label="Marketplace pages">
      {page > 1 ? <Link href={customerCatalogHref({ ...state, page: 1 })} aria-label="First page">First</Link> : <span aria-disabled="true">First</span>}
      {page > 1 ? <Link href={customerCatalogHref({ ...state, page: page - 1 })} aria-label="Previous page">Previous</Link> : <span aria-disabled="true">Previous</span>}
      <span>Page {page} of {pageCount}</span>
      {page < pageCount ? <Link href={customerCatalogHref({ ...state, page: page + 1 })} aria-label="Next page">Next</Link> : <span aria-disabled="true">Next</span>}
      {page < pageCount ? <Link href={customerCatalogHref({ ...state, page: pageCount })} aria-label="Last page">Last</Link> : <span aria-disabled="true">Last</span>}
    </nav>}
  </div>;
}
