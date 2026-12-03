import assert from "node:assert/strict";
import test from "node:test";

const { describeListingPublishBlockers } = await import("../src/modules/catalog/publish-feedback.ts");

test("publish feedback explains hidden website-address and topic-review blocks without exposing record values", () => {
  const blockers = describeListingPublishBlockers([
    { field: "buyerCopy", code: "HIDDEN_WEBSITE_ADDRESS_IN_BUYER_COPY" },
    { field: "topicPermissions", code: "TOPIC_FLAGS_MUST_BE_REVIEWED" },
  ]);

  assert.deepEqual(blockers.map(({ field, label }) => [field, label]), [
    ["buyerCopy", "Customer-facing text"],
    ["topicPermissions", "Topic permissions"],
  ]);
  assert.match(blockers[0].message, /website address/i);
  assert.match(blockers[0].message, /remove the address|enable URL visibility/i);
  assert.match(blockers[1].message, /Yes or No/);
  assert.ok(blockers.every((blocker) => !JSON.stringify(blocker).includes("example.com")));
});

test("publish feedback uses allowlisted descriptions, deduplicates checks, and hides unknown validator details", () => {
  const blockers = describeListingPublishBlockers([
    { field: "title", code: "INVALID_TEXT" },
    { field: "title", code: "INVALID_TEXT" },
    { field: "supplierId", code: "SUPPLIER_REQUIRED" },
    { field: "internalSecret", code: "SECRET_VALUE_FROM_DB" },
  ]);

  assert.equal(blockers.length, 3);
  assert.equal(blockers[0].label, "Title");
  assert.equal(blockers[0].message, "Enter a title up to 120 characters.");
  assert.equal(blockers[1].label, "Source supplier");
  assert.equal(blockers[1].message, "Assign an available source supplier.");
  assert.equal(blockers[2].label, "Listing details");
  assert.equal(blockers[2].message, "Review this listing detail before publishing.");
  assert.ok(blockers.every((blocker) => !JSON.stringify(blocker).includes("SECRET_VALUE_FROM_DB")));
});
