import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { canApplyCartHydration, resolveCatalogStep } from "../src/modules/orders/catalog-navigation.ts";

test("catalog filters and pagination preserve native link navigation", async () => {
  const source = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/app/customer/customer.module.css", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/customer/catalog/page.tsx", import.meta.url), "utf8");
  const filters = source.slice(source.indexOf("export function CatalogFilters"), source.indexOf("export function CatalogPagination"));
  const pagination = source.slice(source.indexOf("export function CatalogPagination"));

  assert.match(filters, /<form className="catalogFilters" onSubmit=\{apply\}>/);
  assert.doesNotMatch(filters, /<button[^>]*onClick=\{\(\) => router\.push/);
  assert.match(pagination, /customerCatalogHref\(\{ \.\.\.state, page: 1 \}\)/);
  assert.match(pagination, /customerCatalogHref\(\{ \.\.\.state, page: page - 1 \}\)/);
  assert.match(pagination, /customerCatalogHref\(\{ \.\.\.state, page: page \+ 1 \}\)/);
  assert.match(source, /if \(state\.search\) params\.set\("q", state\.search\)/);
  assert.match(source, /if \(state\.category\) params\.set\("category", state\.category\)/);
  assert.match(filters, /name="country"/);
  assert.match(filters, /name="language"/);
  assert.match(filters, /name="doFollowOnly"/);
  assert.match(source, /if \(state\.country\) params\.set\("country", state\.country\)/);
  assert.match(source, /if \(state\.language\) params\.set\("language", state\.language\)/);
  assert.match(source, /if \(state\.doFollowOnly\) params\.set\("doFollowOnly", "1"\)/);
  assert.match(source, /pageSize: String\(state\.pageSize\), sort: state\.sort/);
  assert.match(source, /aria-label="Listing layout"/);
  assert.match(source, /aria-label="Listings per page"/);
  assert.match(source, /aria-label="Sort listings"/);
  assert.match(source, /aria-current=\{state\.layout === "rows" \? "page" : undefined\}/);
  const customerQuery = await readFile(new URL("../src/server/catalog/customer.ts", import.meta.url), "utf8");
  assert.match(customerQuery, /eq\(listing\.countryCode, country\)/);
  assert.match(customerQuery, /eq\(listing\.primaryLanguage, language\)/);
  assert.match(customerQuery, /eq\(listing\.linkType, "DOFOLLOW"\)/);
  assert.match(customerQuery, /orderBy\(desc\(listing\.customerPriorityPinned\), sortOrder, asc\(listing\.id\)\)/);
  assert.match(customerQuery, /limit\(pagination\.pageSize\)\.offset\(listingIds \? 0 : pagination\.offset\)/);
  assert.doesNotMatch(customerQuery, /customerPriorityPinned:\s*listing\.customerPriorityPinned/);
  assert.match(page, /customerCatalogPageSize\(firstQueryValue\(params\.pageSize\)\)/);
  assert.match(page, /customerCatalogSort\(firstQueryValue\(params\.sort\)\)/);
  assert.match(page, /customerCatalogLayout\(firstQueryValue\(params\.layout\)\)/);
  assert.match(source, /useEffect\(\(\) => \{ if \(error\) errorRef\.current\?\.focus\(\); \}, \[error\]\)/);
  assert.match(source, /role="alert" tabIndex=\{-1\}/);
  assert.match(styles, /catalogPagination a:focus-visible/);
  assert.match(styles, /catalogFlow \.catalogSecondaryButton/);
  assert.match(styles, /catalogStaleDisclosure \.catalogSecondaryButton/);
});

test("customer ordering separates listing selection, item details, and final review", async () => {
  const source = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/customer/catalog/page.tsx", import.meta.url), "utf8");
  const listingCards = source.slice(source.indexOf("{step === \"browse\""), source.indexOf("{selectedCount > 0"));
  const detailsFlow = source.slice(source.indexOf("{step === \"details\""), source.indexOf("</> : <>", source.indexOf("{step === \"details\"")));

  assert.match(source, /stepForOrganization.*step: "browse"/);
  assert.match(source, /The stated term describes the publisher&apos;s intent/);
  assert.match(source, /Website address hidden · revealed after a qualifying wallet recharge/);
  assert.doesNotMatch(listingCards, /Destination URL|Anchor text|<textarea/);
  assert.match(source, /Complete the destination URL, anchor text, and/);
  assert.match(source, /function removeSelected\(listingId: string\)/);
  assert.match(source, /Remove from cart/);
  assert.match(detailsFlow, /Copy shared details across selected placements/);
  assert.match(source, /Review \{item\.useWriting \? "writing brief" : "article"\}/);
  assert.match(source, /shareWithPublicationPartner: true/);
  assert.match(source, /idempotencyKey: idempotencyKeyRef\.current/);
  assert.match(page, /filterProps=\{/);
});

test("marketplace navigation opens listings while the floating cart explicitly opens saved order details", async () => {
  const catalog = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/customer/catalog/page.tsx", import.meta.url), "utf8");
  const nav = await readFile(new URL("../src/app/customer/workspace-nav.tsx", import.meta.url), "utf8");
  const cart = await readFile(new URL("../src/app/customer/customer-cart-button.tsx", import.meta.url), "utf8");
  const home = await readFile(new URL("../src/app/customer/page.tsx", import.meta.url), "utf8");
  const orders = await readFile(new URL("../src/app/customer/orders/orders-view.tsx", import.meta.url), "utf8");

  assert.match(nav, /item\.href === "\/customer\/catalog" \? "&view=marketplace"/);
  assert.match(home, /customer\/catalog\?organizationId=\$\{encodeURIComponent\(organization\.id\)\}&view=marketplace/);
  assert.match(orders, /customer\/catalog\?organizationId=\$\{encodeURIComponent\(organizationId\)\}&view=marketplace/);
  assert.match(page, /params\.view[\s\S]*viewIntent === "marketplace" \|\| viewIntent === "details"/);
  assert.match(catalog, /resolveCatalogStep\(\{ viewIntent, cartLoaded, selectedCount, savedStep/);
  assert.match(catalog, /resolveCatalogStep\(\{\s*viewIntent: null,\s*cartLoaded: true/);
  assert.match(catalog, /cartLoadedRef\.current && !canApplyCartHydration\(hydrationRevision, cartDraftRevisionRef\.current\)/);
  assert.match(catalog, /cartDraftRevisionRef\.current \+= 1/);
  assert.match(catalog, /async function removeSelected\(listingId: string\) \{\s*if \(cartBusy \|\| !cartLoaded\) return;\s*cartDraftRevisionRef\.current \+= 1/);
  assert.match(catalog, /async function clearCart\(\) \{\s*if \(cartBusy \|\| !cartLoaded\) return;\s*cartDraftRevisionRef\.current \+= 1/);
  assert.match(catalog, /if \(nextStep === "browse"\) \{\s*if \(!hasPendingOffPageDraft\)/);
  assert.match(catalog, /view: "marketplace"/);
  assert.match(catalog, /sessionStorage\.setItem\(cartStepStorageKey\(organizationId\), nextStep\)/);
  assert.match(catalog, /url\.searchParams\.delete\("view"\)/);
  assert.match(cart, /href=\{`\/customer\/catalog\?organizationId=\$\{encodeURIComponent\(organizationId\)\}&view=\$\{isMarketplace \? "marketplace" : "details"\}`\}/);
  assert.match(cart, /isMarketplace \? "View marketplace" : "Edit order details"/);
});

test("catalog navigation intent resolves against cart loading and each organization's saved step", () => {
  assert.equal(resolveCatalogStep({ viewIntent: "marketplace", cartLoaded: true, selectedCount: 2, savedStep: "details" }), "browse");
  assert.equal(resolveCatalogStep({ viewIntent: "details", cartLoaded: true, selectedCount: 2, savedStep: "browse" }), "details");
  assert.equal(resolveCatalogStep({ viewIntent: "details", cartLoaded: true, selectedCount: 0, savedStep: "details" }), "browse");
  assert.equal(resolveCatalogStep({ viewIntent: null, cartLoaded: true, selectedCount: 2, savedStep: "review" }), "review");
  assert.equal(resolveCatalogStep({ viewIntent: null, cartLoaded: false, selectedCount: 0, savedStep: "browse", fallbackStep: "details" }), "details");
});

test("cart hydration cannot overwrite a newer local edit", () => {
  assert.equal(canApplyCartHydration(4, 4), true);
  assert.equal(canApplyCartHydration(4, 5), false);
});

test("changed off-page selections reload through the customer projection and require fresh review", async () => {
  const route = await readFile(new URL("../src/app/api/customer/orders/route.ts", import.meta.url), "utf8");
  const browser = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  assert.match(route, /listCustomerListings\(request.headers, requestedOrganizationId, \{ listingIds \}\)/);
  assert.match(browser, /setConsent\(false\);\s*setPolicyAccepted\(false\);[\s\S]*refreshed.get\(id\)/);
  assert.match(browser, /draft: item.draft[\s\S]*unavailable: true[\s\S]*setStep\("details"\)/);
  assert.match(browser, /Turn it off and provide your own article/);
  assert.match(browser, /disclosureVersions: CHECKOUT_DISCLOSURES/);
  assert.match(browser, /CHECKOUT_DISCLOSURES_CHANGED[\s\S]*setDisclosuresOutdated\(true\)/);
  assert.match(browser, /outdatedDisclosureRef\.current\?\.focus\(\)/);
  assert.match(browser, /Checkout terms changed while this page was open[\s\S]*Reload current terms/);
  assert.match(browser, /window\.location\.reload\(\)/);
});

test("clear-cart confirmation uses a full-width review row and defaults focus to keeping the cart", async () => {
  const source = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../src/app/customer/customer.module.css", import.meta.url), "utf8");
  assert.match(source, /className="catalogClearCartConfirmation"[^>]*aria-labelledby="catalog-clear-cart-title"/);
  assert.match(source, /ref=\{clearCartCancelRef\}[^>]*className="catalogClearCartCancel"/);
  assert.match(source, /for everyone in your organization/);
  assert.match(source, /Remove all placements/);
  assert.match(source, /useLayoutEffect\(\(\) => \{ if \(confirmClearCart\) clearCartCancelRef\.current\?\.focus\(\); \}, \[confirmClearCart\]\)/);
  assert.match(source, /className="catalogCartSummary"/);
  assert.match(source, /className="catalogOrderTray" data-clear-confirmation=\{confirmClearCart \? "true" : "false"\}/);
  assert.match(styles, /catalogClearCartConfirmation\) \{ display: grid; grid-column: 1 \/ -1;/);
  assert.match(styles, /catalogOrderTray\[data-clear-confirmation="true"\]\) \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(styles, /catalogOrderTray\[data-clear-confirmation="true"\] \.catalogCartActions\) \{ grid-column: 1; grid-row: auto;/);
  assert.match(styles, /catalogClearCartConfirm\) \{ border: 1px solid var\(--error\); background: var\(--error-soft\);/);
  assert.match(styles, /catalogClearCartConfirmationActions\) \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(styles, /catalogClearCartConfirmationActions button\) \{ grid-column: auto; width: 100%; \}/);
});

test("catalog row details support mouse hover, keyboard focus, and a closing touch control", async () => {
  const source = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const details = source.slice(source.indexOf("function CatalogRowDetails"), source.indexOf("function CatalogListingRow"));

  assert.match(details, /onPointerEnter=\{\(event\) => \{ if \(event\.pointerType === "mouse"\) setHovered\(true\); \}\}/);
  assert.match(details, /onPointerLeave=\{\(event\) => \{ if \(event\.pointerType === "mouse"\) setHovered\(false\); \}\}/);
  assert.match(details, /if \(event\.detail > 0 && opened\) \{ setOpened\(false\); setFocused\(false\); event\.currentTarget\.blur\(\); \}\s*else setOpened\(true\)/);
  assert.match(details, /onKeyDown=\{\(event\) => \{ if \(event\.key === "Escape"\) \{ setOpened\(false\); setFocused\(false\); setHovered\(false\); event\.currentTarget\.blur\(\); \} \}\}/);
  assert.match(details, /<div><span>Traffic<\/span><strong>\{countryName\(listing\.countryCode\)\}<\/strong><\/div>/);
  assert.match(source, /<span>Traffic<\/span><strong>\{countryName\(listing\.countryCode\)\}<\/strong>/);
});


test("catalog row metrics show scope and details panel keeps a continuous hover path", async () => {
  const source = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/app/customer/customer.module.css", import.meta.url), "utf8");
  const row = source.slice(source.indexOf("function CatalogListingRow"), source.indexOf("export function CatalogBrowser"));

  assert.match(row, /<small>\{metricScopeLabel\(metric\.metricScope\)\}<\/small>/);
  assert.match(css, /\.marketplaceRowsScope :global\(\.catalogRowDetailsPanel\) \{ position:absolute; top:100%;/);
});
