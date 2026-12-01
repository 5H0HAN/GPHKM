import test from "node:test";
import assert from "node:assert/strict";
import { projectFulfillmentPartyDetails } from "../src/modules/fulfillment/party-details.ts";

test("staff fulfillment party projection identifies the customer and platform listing without supplier data", () => {
  assert.deepEqual(projectFulfillmentPartyDetails({
    customerName: "Order Actor",
    customerEmail: "order-actor@example.invalid",
    commercialSource: "PLATFORM_OWNED",
    sourceSupplierName: null,
    sourceSupplierContactName: null,
    sourceSupplierEmail: null,
  }), {
    customer: { name: "Order Actor", email: "order-actor@example.invalid" },
    source: { label: "Platform Listed", supplier: null },
  });
});

test("supplier-sourced order projection exposes only the source supplier's operational contact", () => {
  assert.deepEqual(projectFulfillmentPartyDetails({
    customerName: "Order Actor",
    customerEmail: "order-actor@example.invalid",
    commercialSource: "SUPPLIER_SOURCED",
    sourceSupplierName: "Example Supplier",
    sourceSupplierContactName: "Ops Contact",
    sourceSupplierEmail: "ops@example.invalid",
    sourceCostMinor: "999999",
    billingEmail: "billing@example.invalid",
  }), {
    customer: { name: "Order Actor", email: "order-actor@example.invalid" },
    source: {
      label: "Supplier Sourced",
      supplier: { name: "Example Supplier", contactName: "Ops Contact", email: "ops@example.invalid" },
    },
  });
});

test("missing or unknown sourcing snapshot fails closed without guessing from the fulfillment route", () => {
  assert.deepEqual(projectFulfillmentPartyDetails({
    customerName: null,
    customerEmail: null,
    commercialSource: null,
    sourceSupplierName: "Unexpected Supplier",
    sourceSupplierContactName: "Unexpected Contact",
    sourceSupplierEmail: "unexpected@example.invalid",
  }), {
    customer: { name: null, email: null },
    source: { label: "Source details unavailable", supplier: null },
  });
});
