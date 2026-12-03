export type ImportBatchStopReason = "ROW_REVIEW_REQUIRED" | "SUPPLIER_INACTIVE" | "OUTCOME_UNCONFIRMED";

export type ImportBatchProgress = { remainingCount: number };
export type ImportBatchApplyResult = {
  appliedCount: number | null;
  skippedCount: number;
  remainingCount: number | null;
  stopReason: ImportBatchStopReason | null;
};

function expectedStopReason(error: unknown): ImportBatchStopReason | null {
  if (!(error instanceof Error)) return null;
  if (error.message === "IMPORT_REVIEW_CHANGED") return "ROW_REVIEW_REQUIRED";
  if (error.message === "SUPPLIER_INACTIVE") return "SUPPLIER_INACTIVE";
  return null;
}

async function readProgressSafely(readProgress: () => Promise<ImportBatchProgress>) {
  try {
    return await readProgress();
  } catch {
    return null;
  }
}

/** Apply reviewed selections in bounded atomic chunks and never guess about an ambiguous commit. */
export async function applyImportSelectionsInChunks<Selection>(
  selections: Selection[],
  applyChunk: (chunk: Selection[]) => Promise<{ appliedCount: number; skippedCount: number }>,
  readProgress: () => Promise<ImportBatchProgress>,
): Promise<ImportBatchApplyResult> {
  let appliedCount = 0;
  let skippedCount = 0;

  for (let offset = 0; offset < selections.length; offset += 50) {
    let result: { appliedCount: number; skippedCount: number };
    try {
      result = await applyChunk(selections.slice(offset, offset + 50));
    } catch (error) {
      const stopReason = expectedStopReason(error);
      if (stopReason && appliedCount === 0) throw error;
      const progress = await readProgressSafely(readProgress);
      return {
        appliedCount: stopReason ? appliedCount : null,
        skippedCount,
        remainingCount: progress?.remainingCount ?? null,
        stopReason: stopReason ?? "OUTCOME_UNCONFIRMED",
      };
    }

    appliedCount += result.appliedCount;
    skippedCount += result.skippedCount;
    if (result.skippedCount > 0) {
      const progress = await readProgressSafely(readProgress);
      return {
        appliedCount: progress ? appliedCount : null,
        skippedCount,
        remainingCount: progress?.remainingCount ?? null,
        stopReason: progress ? "ROW_REVIEW_REQUIRED" : "OUTCOME_UNCONFIRMED",
      };
    }
  }

  const progress = await readProgressSafely(readProgress);
  if (!progress) return { appliedCount: null, skippedCount, remainingCount: null, stopReason: "OUTCOME_UNCONFIRMED" };
  return { appliedCount, skippedCount, remainingCount: progress.remainingCount, stopReason: null };
}

export function importBatchStopMessage(reason: string | undefined): string | null {
  switch (reason) {
    case "ROW_REVIEW_REQUIRED":
      return "Processing stopped because a row changed or now needs review. Refresh the batch to confirm current row statuses before continuing. Nothing was published.";
    case "SUPPLIER_INACTIVE":
      return "The supplier became inactive while the batch was processing. Refresh to confirm which drafts were created, then activate the supplier before continuing. Nothing was published.";
    case "OUTCOME_UNCONFIRMED":
      return "We couldn’t confirm whether the last batch chunk completed. Refresh and reconcile the current row statuses before retrying. Nothing was published.";
    default:
      return null;
  }
}
