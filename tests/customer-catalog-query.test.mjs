import assert from "node:assert/strict";
import test from "node:test";
import {
  CUSTOMER_CATALOG_PAGE_SIZES,
  customerCatalogLookupPageSize,
  customerCatalogLayout,
  customerCatalogPageSize,
  customerCatalogPagination,
  customerCatalogSort,
} from "../src/modules/catalog/customer-query.ts";
import { LISTING_COUNTRIES, countryName } from "../src/modules/catalog/countries.ts";

test("customer catalog accepts only its bounded page sizes and sort allowlist", () => {
  assert.deepEqual(CUSTOMER_CATALOG_PAGE_SIZES, [20, 50, 100]);
  assert.equal(customerCatalogPageSize("50"), 50);
  assert.equal(customerCatalogPageSize(100), 100);
  for (const value of ["0", "101", "1e3", "999999", ["50"], null, undefined]) {
    assert.equal(customerCatalogPageSize(value), 20);
  }
  assert.equal(customerCatalogSort("title-desc"), "title-desc");
  assert.equal(customerCatalogSort("website-url-desc"), "price-asc");
  assert.equal(customerCatalogSort("country-asc"), "price-asc");
  assert.equal(customerCatalogLayout("cards"), "cards");
  assert.equal(customerCatalogLayout("table"), "rows");
});

test("internal cart lookup can hydrate all 25 items without widening customer page sizes", () => {
  assert.equal(customerCatalogLookupPageSize(25), 25);
  assert.equal(customerCatalogLookupPageSize(40), 25);
  assert.equal(customerCatalogLookupPageSize(0), 1);
  assert.equal(customerCatalogPageSize(25), 20);
});

test("customer catalog pagination clamps pages and computes stable bounded offsets", () => {
  assert.deepEqual(customerCatalogPagination("2", 121, "50"), {
    page: 2, pageCount: 3, total: 121, pageSize: 50, offset: 50,
  });
  assert.equal(customerCatalogPagination("999", 121, 50).page, 3);
  assert.equal(customerCatalogPagination("1e3", 121, 50).page, 1);
  assert.equal(customerCatalogPagination(1, -4, 20).pageCount, 1);
});


test("country labels and sorting stay stable across server and browser ICU versions", () => {
  assert.equal(countryName("fk"), "Falkland Islands");
  assert.equal(countryName("us"), "United States");
  assert.equal(new Set(LISTING_COUNTRIES.map(({ code }) => code)).size, LISTING_COUNTRIES.length);
  const names = LISTING_COUNTRIES.map(({ name }) => name);
  const sorted = [...names].sort((left, right) => {
    const a = left.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const b = right.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    return a < b ? -1 : a > b ? 1 : 0;
  });
  assert.deepEqual(names, sorted);
});
