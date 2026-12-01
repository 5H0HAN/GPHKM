export type CatalogStep = "browse" | "details" | "review";
export type CatalogViewIntent = "marketplace" | "details" | null;

export function canApplyCartHydration(requestRevision: number, currentRevision: number): boolean {
  return requestRevision === currentRevision;
}

export function resolveCatalogStep({
  viewIntent,
  cartLoaded,
  selectedCount,
  savedStep,
  fallbackStep = "browse",
}: {
  viewIntent: CatalogViewIntent;
  cartLoaded: boolean;
  selectedCount: number;
  savedStep: CatalogStep;
  fallbackStep?: CatalogStep;
}): CatalogStep {
  if (viewIntent === "marketplace") return "browse";
  if (viewIntent === "details" && (!cartLoaded || selectedCount > 0)) return "details";
  if (!cartLoaded) return fallbackStep;
  return selectedCount > 0 ? savedStep : "browse";
}
