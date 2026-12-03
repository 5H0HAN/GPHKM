import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
const batchApply = await import("../src/modules/catalog/import-batch-apply.ts");

test("ready drafts can be created across pages while unresolved rows remain staged", async () => {
  const service = await readFile(new URL("../src/server/catalog/imports.ts", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/app/staff/(console)/suppliers/imports/[batchId]/page.tsx", import.meta.url), "utf8");
  const actions = await readFile(new URL("../src/app/staff/(console)/suppliers/imports/[batchId]/actions.ts", import.meta.url), "utf8");
  const readyApply = service.match(/export async function applyAllReadyImportRows[\s\S]*?\n}\n/);
  assert.ok(readyApply, "server action performs a bounded all-pages ready-row apply");
  assert.match(readyApply[0], /row\.status === "READY" && row\.price !== null && Boolean\(row\.categories\?\.length\)/);
  assert.match(readyApply[0], /applyImportSelectionsInChunks\(review\.selections/);
  assert.match(readyApply[0], /getImportApplyProgress\(headers, batchId\)/);
  assert.match(page, /Create ready drafts/);
  assert.match(page, /Rows needing review stay staged/);
  assert.match(page, /Nothing was published/);
  assert.match(page, /importBatchStopMessage\(query\.batchStopped\)/);
  assert.match(actions, /applyReadyImportRowsAction/);
  assert.match(actions, /message === "SUPPLIER_INACTIVE" \? "supplier-inactive"/);
});

test("ambiguous chunk failure requires reconciliation and never reports stale counts", async () => {
  let call = 0;
  const outcome = await batchApply.applyImportSelectionsInChunks(Array.from({ length: 100 }, (_, index) => index), async (chunk) => {
    call += 1;
    if (call === 2) throw new Error("connection reset after commit");
    return { appliedCount: chunk.length, skippedCount: 0 };
  }, async () => ({ remainingCount: 51 }));
  assert.equal(outcome.stopReason, "OUTCOME_UNCONFIRMED");
  assert.equal(outcome.appliedCount, null);
  assert.equal(outcome.remainingCount, 51, "remaining count is reread from current row statuses");
  assert.match(batchApply.importBatchStopMessage(outcome.stopReason), /reconcile the current row statuses before retrying/);
});

test("supplier deactivation after a completed chunk reports refreshed progress", async () => {
  let call = 0;
  const outcome = await batchApply.applyImportSelectionsInChunks(Array.from({ length: 100 }, (_, index) => index), async (chunk) => {
    call += 1;
    if (call === 2) throw new Error("SUPPLIER_INACTIVE");
    return { appliedCount: chunk.length, skippedCount: 0 };
  }, async () => ({ remainingCount: 50 }));
  assert.equal(outcome.stopReason, "SUPPLIER_INACTIVE");
  assert.equal(outcome.appliedCount, 50);
  assert.equal(outcome.remainingCount, 50);
  assert.match(batchApply.importBatchStopMessage(outcome.stopReason), /supplier became inactive/);
});

test("stale row versions and skipped duplicates stop safely, then refresh statuses", async () => {
  await assert.rejects(batchApply.applyImportSelectionsInChunks(["stale"], async () => {
    throw new Error("IMPORT_REVIEW_CHANGED");
  }, async () => ({ remainingCount: 1 })), /IMPORT_REVIEW_CHANGED/);

  const outcome = await batchApply.applyImportSelectionsInChunks(["ready", "new-duplicate"], async () => ({
    appliedCount: 1, skippedCount: 1,
  }), async () => ({ remainingCount: 1 }));
  assert.equal(outcome.stopReason, "ROW_REVIEW_REQUIRED");
  assert.equal(outcome.appliedCount, 1);
  assert.equal(outcome.remainingCount, 1);
});

test("new supplier imports require an active supplier and durable duplicate decisions retain only bounded rationale", async () => {
  const imports = await readFile(new URL("../src/server/catalog/imports.ts", import.meta.url), "utf8");
  const admin = await readFile(new URL("../src/server/catalog/admin.ts", import.meta.url), "utf8");
  const audit = await readFile(new URL("../src/server/audit/append.ts", import.meta.url), "utf8");
  const duplicateDecision = imports.match(/export async function decideStagedDuplicate[\s\S]*?\n}\n/);
  assert.ok(/status: supplier\.status\s*\}\)\.from\(supplier\)[\s\S]*?\.for\("share"\)[\s\S]*?supplierRow\.status !== "ACTIVE"/.test(imports), "staging locks and checks supplier status");
  assert.ok(/found\.status !== "ACTIVE"\) throw new Error\("SUPPLIER_INACTIVE"\)/.test(admin), "draft creation rechecks supplier status");
  assert.ok(duplicateDecision);
  assert.ok(/decisionReason: normalizedReason/.test(duplicateDecision[0]), "decision rationale is copied into immutable event metadata");
  assert.ok(/replace\(\/\[\\u0000-\\u001f\\u007f\]\/g, " "\)/.test(duplicateDecision[0]), "free text is normalized before audit storage");
  assert.ok(/key === "decisionReason"[\s\S]*?value\.length <= 1_000[\s\S]*?!\/\[\\u0000-\\u001f\\u007f\]\//.test(audit), "audit event text is bounded and control-character safe");
});
