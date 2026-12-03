import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LISTING_COUNTRIES, countryName } from "../src/modules/catalog/countries.ts";

test("country options use full English names while retaining ISO alpha-2 values", () => {
  const unitedStates = LISTING_COUNTRIES.find(({ code }) => code === "US");
  assert.deepEqual(unitedStates, { code: "US", name: "United States" });
  assert.ok(LISTING_COUNTRIES.length > 240);
  assert.equal(countryName("gb"), "United Kingdom");
  assert.equal(countryName("legacy"), "legacy");
});

test("staff listing editor presents traffic countries and selectable categories", async () => {
  const form = await readFile(new URL("../src/app/staff/(console)/catalog/listing-form.tsx", import.meta.url), "utf8");
  assert.match(form, /<label>Traffic<select name="countryCode"/);
  assert.match(form, /LISTING_COUNTRIES\.map\(\(\{ code, name \}\) => <option key=\{code\} value=\{code\}>\{name\}<\/option>\)/);
  assert.match(form, /<fieldset className=\{styles\.categorySelection\}[^>]*>[\s\S]*?<legend>Categories \(choose 1–7\)<\/legend>/);
  assert.match(form, /type="checkbox" name="categories" value=\{category\}/);
  assert.match(form, /defaultChecked=\{terms\?\.categories\.includes\(category\)\}/);
  assert.doesNotMatch(form, /use Ctrl\/Cmd|select name="categories" multiple/);
});

test("customer catalog and order offer views show traffic names without changing code-backed filter values", async () => {
  const catalog = await readFile(new URL("../src/app/customer/catalog-browser.tsx", import.meta.url), "utf8");
  const offer = await readFile(new URL("../src/app/customer/orders/equivalent-offer-card.tsx", import.meta.url), "utf8");
  assert.match(catalog, /<dt>Traffic<\/dt><dd>\{countryName\(listing\.countryCode\)\}<\/dd>/);
  assert.match(catalog, /<span>Traffic<\/span><strong>\{countryName\(listing\.countryCode\)\}<\/strong>/);
  assert.match(catalog, /LISTING_COUNTRIES\.map\(\(\{ code, name \}\) => <option key=\{code\} value=\{code\}>\{name\}<\/option>\)/);
  assert.match(offer, /<dt>Traffic<\/dt><dd>\{countryName\(offer\.countryCode\)\}<\/dd>/);
});

test("supplier import corrections use the full traffic-country list and explain private Drive uploads", async () => {
  const importRow = await readFile(new URL("../src/app/staff/(console)/suppliers/imports/[batchId]/import-row.tsx", import.meta.url), "utf8");
  const importPage = await readFile(new URL("../src/app/staff/(console)/suppliers/imports/page.tsx", import.meta.url), "utf8");
  assert.match(importRow, /field === "countryCode"\s*\? <label key=\{field\}>Traffic<select[\s\S]*?LISTING_COUNTRIES\.map\(\(\{ code, name \}\) => <option key=\{code\} value=\{code\}>\{name\}<\/option>\)/);
  assert.match(importRow, /name=\{`field_\$\{field\}`\} defaultValue=\{trafficCode\}/);
  assert.doesNotMatch(importRow, /Country code \(2 letters\)/);
  assert.match(importPage, /private Google Drive spreadsheet, download the file as CSV or XLSX and upload it here/);
  assert.match(importPage, /disabled=\{supplier\.status !== "ACTIVE"\}/);
  assert.match(importPage, /No active suppliers/);
});
