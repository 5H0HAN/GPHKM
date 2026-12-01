import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculatePreHandoffRefund, cancellationCustomerMessage } from "../src/modules/orders/cancellation.ts";

test("pre-handoff cancellation refunds placement and only undelivered writing stages", () => {
  const item = { placementPriceMinor: "12000", writingSelected: true, writingFirstStageMinor: "3000", writingFinalStageMinor: "2000" };
  assert.equal(calculatePreHandoffRefund({ ...item, writingState: "WAITING_FOR_FIRST_DRAFT" }), "17000");
  assert.equal(calculatePreHandoffRefund({ ...item, writingState: "FIRST_DRAFT_READY" }), "14000");
  assert.equal(calculatePreHandoffRefund({ ...item, writingState: "REVISION_REQUESTED" }), "14000");
  assert.equal(calculatePreHandoffRefund({ ...item, writingState: "FINAL_DRAFT_READY" }), "12000");
  assert.equal(calculatePreHandoffRefund({ ...item, writingState: "CUSTOMER_DECLINED_FINAL" }), "12000");
  assert.equal(calculatePreHandoffRefund({ ...item, writingState: "APPROVED_FIRST" }), "12000");
  assert.equal(calculatePreHandoffRefund({ placementPriceMinor: "12000", writingSelected: false, writingFirstStageMinor: "0", writingFinalStageMinor: "0" }), "12000");
});

test("refund calculation rejects missing writing state and malformed money", () => {
  assert.throws(() => calculatePreHandoffRefund({ placementPriceMinor: "12000", writingSelected: true, writingFirstStageMinor: "3000", writingFinalStageMinor: "2000" }));
  assert.throws(() => calculatePreHandoffRefund({ placementPriceMinor: "12.00", writingSelected: false, writingFirstStageMinor: "0", writingFinalStageMinor: "0" }));
  assert.throws(() => calculatePreHandoffRefund({ placementPriceMinor: "0", writingSelected: false, writingFirstStageMinor: "0", writingFinalStageMinor: "0" }));
});

test("customer cancellation message exposes only GPHKM review and wallet outcomes", () => {
  assert.match(cancellationCustomerMessage("REQUESTED"), /under review/);
  assert.match(cancellationCustomerMessage("APPROVED"), /organization wallet/);
  assert.throws(() => cancellationCustomerMessage("SUPPLIER_SOURCED"));
});

test("database boundary locks the item, enforces handoff cutoffs, and posts a ledger credit atomically", async () => {
  const migration = await readFile(new URL("../src/db/migrations/0017_order_item_cancellation.sql", import.meta.url), "utf8");
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /handed_off_at IS NOT NULL/);
  assert.match(migration, /work_started_at IS NOT NULL/);
  assert.match(migration, /'SENDING','UNKNOWN','ACCEPTED','DELIVERED','DELIVERY_ISSUE','MANUAL_SENT'/);
  assert.match(migration, /'ITEM_CANCELLATION_REFUND'/);
  assert.match(migration, /'CANCELED_REFUNDED'/);
  assert.match(migration, /REVOKE INSERT, UPDATE, DELETE ON order_item_cancellation_request FROM gphkm_runtime/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.gphkm_decide_order_item_cancellation/);
  assert.match(migration, /public\.gphkm_staff_can_read_order_item/);
});

test("unresolved supplier provider events block customer cancellation and staff decisions in PostgreSQL", async () => {
  const migration = await readFile(new URL("../src/db/migrations/0209_block_cancellation_on_unresolved_supplier_events.sql", import.meta.url), "utf8");
  assert.match(migration, /supplier_packet_item packet_item[\s\S]*?JOIN public\.supplier_packet_attempt attempt[\s\S]*?JOIN public\.supplier_packet_provider_event provider_event/);
  assert.match(migration, /provider_event\.state = 'RECONCILIATION_REQUIRED'/);
  assert.match(migration, /gphkm_customer_can_request_item_cancellation[\s\S]*?gphkm_supplier_packet_has_unresolved_provider_event/);
  assert.match(migration, /CREATE TRIGGER order_item_fulfillment_block_unresolved_provider_event_cancellation/);
  assert.match(migration, /CREATE TRIGGER order_item_cancellation_block_unresolved_provider_event_decision/);
  const override = await readFile(new URL("../src/db/migrations/0210_superadmin_unresolved_cancellation_denial.sql", import.meta.url), "utf8");
  assert.match(override, /NEW\.state = 'DENIED'[\s\S]*?gphkm_is_active_staff\(actor_id, 'SUPER_ADMIN'\)/);
  const smoke = await readFile(new URL("../scripts/check-local-rls.ts", import.meta.url), "utf8");
  assert.match(smoke, /proving unresolved late supplier delivery evidence blocks cancellation and refunds/);
});

test("staff cancellation review queue is paginated under the refund approval role", async () => {
  const service = await readFile(new URL("../src/server/orders/cancellation.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/staff/(console)/support/cancellations.tsx", import.meta.url), "utf8");
  const action = await readFile(new URL("../src/app/staff/(console)/support/cancellation-actions.ts", import.meta.url), "utf8");
  const migration = await readFile(new URL("../src/db/migrations/0101_cancellation_queue_index.sql", import.meta.url), "utf8");
  assert.match(service, /requireStaffAccess\(headers, "refund\.pre-handoff\.approve"\)/);
  assert.match(service, /staffCatalogPagination\(requestedPage, count\?\.total \?\? 0\)/);
  assert.match(service, /orderBy\(orderItemCancellationRequest\.requestedAt, orderItemCancellationRequest\.id\)/);
  assert.match(page, /Cancellation request pages/);
  assert.match(action, /cancellationPage/);
  assert.match(migration, /order_item_cancellation_queue_idx/);
});
