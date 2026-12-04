import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("customer ordering applies private pin priority before an allowlisted stable sort", async () => {
  const query = await readFile(new URL("../src/server/catalog/customer.ts", import.meta.url), "utf8");
  const route = await readFile(new URL("../src/app/customer/catalog/page.tsx", import.meta.url), "utf8");
  assert.match(query, /orderBy\(desc\(listing\.customerPriorityPinned\), sortOrder, asc\(listing\.id\)\)/);
  assert.doesNotMatch(query, /customerPriorityPinned:\s*listing\.customerPriorityPinned/);
  assert.match(query, /\.limit\(pagination\.pageSize\)\.offset\(listingIds \? 0 : pagination\.offset\)/);
  assert.match(query, /customerCatalogLookupPageSize\(listingIds\.length\)/);
  assert.match(query, /const pagination = listingIds\s*\?\s*\{ page: 1, pageCount: 1, total, pageSize: requestedPageSize, offset: 0 \}/);
  assert.doesNotMatch(query, /"country-(?:asc|desc)":/);
  assert.match(route, /customerCatalogPageSize\(firstQueryValue\(params\.pageSize\)\)/);
  assert.match(route, /customerCatalogSort\(firstQueryValue\(params\.sort\)\)/);
  assert.match(route, /customerCatalogLayout\(firstQueryValue\(params\.layout\)\)/);
});

test("pin changes require catalog staff authority, serialize with listing edits, and append an audit event", async () => {
  const server = await readFile(new URL("../src/server/catalog/admin.ts", import.meta.url), "utf8");
  const start = server.indexOf("export async function setListingCustomerPriority");
  const end = server.indexOf("\nexport async function ", start + 1);
  const body = server.slice(start, end);
  const migration = await readFile(new URL("../src/db/migrations/0219_customer_catalog_priority.sql", import.meta.url), "utf8");
  assert.match(body, /staffTransaction\(headers, "catalog\.manage"/);
  assert.match(body, /pg_advisory_xact_lock\(hashtextextended\('gphkm:catalog-listing:'/);
  assert.match(body, /if \(pinned && row\.status !== "LIVE"\)/);
  assert.match(body, /CATALOG_LISTING_PINNED/);
  assert.match(body, /CATALOG_LISTING_UNPINNED/);
  assert.match(body, /await appendAuditEvent\(tx/);
  assert.match(migration, /customer_priority_pinned boolean NOT NULL DEFAULT false/);
  assert.match(migration, /WHERE status = 'LIVE'/);
});

test("staff gets pin controls while the customer presentation has no pin badge", async () => {
  const staffPage = await readFile(new URL("../src/app/staff/(console)/catalog/page.tsx", import.meta.url), "utf8");
  const action = await readFile(new URL("../src/app/staff/(console)/catalog/actions.ts", import.meta.url), "utf8");
  const customerBrowser = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  assert.match(staffPage, /ListingPinActionForm/);
  assert.match(action, /requestedPin !== "true" && requestedPin !== "false"/);
  assert.doesNotMatch(customerBrowser, /customerPriorityPinned|pinned listing|pinned for customers/i);
  assert.match(customerBrowser, /onPointerEnter=\{\(event\) => \{ if \(event\.pointerType === "mouse"\) setHovered\(true\); \}\}/);
  assert.match(customerBrowser, /onFocusCapture=\{\(\) => setFocused\(true\)\}/);
  assert.match(customerBrowser, /aria-expanded=\{expanded\}/);
  assert.match(customerBrowser, /No approved traffic history is available/);
});
