import { containsWebsiteAddress, normalizeWebsiteUrl } from "./domain.ts";

export type ImportPublicationCheck = { label: string; message: string };

const topicPermissions = [
  ["allowsSportsAndGaming", "Sports and gaming"],
  ["allowsPharmacy", "Pharmacy"],
  ["allowsCrypto", "Crypto"],
  ["allowsForeignLanguage", "Foreign language"],
] as const;

/** Checks that matter before a staged supplier row can be published. Draft creation stays independent. */
export function buildImportPublicationChecks(values: Record<string, unknown>): ImportPublicationCheck[] {
  const checks: ImportPublicationCheck[] = [];
  for (const [field, label] of topicPermissions) {
    if (typeof values[field] !== "boolean") checks.push({ label, message: "Choose Yes or No before publishing." });
  }

  const websiteUrl = normalizeWebsiteUrl(values.websiteUrl);
  const hostname = websiteUrl?.replace(/^https:\/\//, "").replace(/\/$/, "");
  const buyerCopy = [values.title, values.description].filter((value): value is string => typeof value === "string");
  if (buyerCopy.some((text) => containsWebsiteAddress(text, hostname))) {
    checks.push({
      label: "Customer-facing text",
      message: "A website address appears in the title or description. The URL is hidden by default for supplier imports. Remove the address or review URL visibility in the listing editor before publishing.",
    });
  }
  return checks;
}
