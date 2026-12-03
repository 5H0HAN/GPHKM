import type { ListingValidationError } from "./domain.ts";

export type ListingPublishBlocker = { field: string; label: string; message: string };

const fieldLabels: Record<string, string> = {
  title: "Title", description: "Description", buyerRequirements: "Buyer requirements", websiteUrl: "Website URL",
  countryCode: "Traffic", primaryLanguage: "Language", categories: "Categories", retailPriceCents: "Retail price",
  linkType: "Link type", linkValidity: "Placement term", turnaroundDays: "Turnaround days",
  allowsSportsAndGaming: "Sports and gaming", allowsPharmacy: "Pharmacy", allowsCrypto: "Crypto",
  allowsForeignLanguage: "Foreign language", sponsoredContentMarking: "Sponsored marking",
  writingEnabled: "Writing add-on", writingPriceCents: "Writing price", writingTurnaroundDays: "Writing turnaround",
  commercialSource: "Listing source", supplierId: "Source supplier", fulfillmentSupplierId: "Fulfillment supplier",
  topicPermissions: "Topic permissions", buyerCopy: "Customer-facing text",
};

const fieldMessages: Record<string, Record<string, string>> = {
  title: { INVALID_TEXT: "Enter a title up to 120 characters." },
  description: { INVALID_TEXT: "Enter a description up to 4,000 characters." },
  buyerRequirements: { INVALID_TEXT: "Enter buyer requirements up to 4,000 characters, or leave them blank." },
  websiteUrl: { INVALID_HTTPS_ORIGIN: "Enter a valid HTTPS website URL." },
  countryCode: { INVALID_COUNTRY_CODE: "Choose a supported traffic country." },
  primaryLanguage: { INVALID_LANGUAGE: "Choose a supported language." },
  categories: { INVALID_CATEGORIES: "Choose one to seven supported categories." },
  retailPriceCents: { INVALID_MONEY: "Enter a positive retail price in USD." },
  linkType: { INVALID_LINK_TYPE: "Choose a supported link type." },
  linkValidity: { INVALID_VALIDITY: "Choose a supported placement term." },
  turnaroundDays: { INVALID_TURNAROUND: "Enter a whole number of days from 1 to 365." },
  allowsSportsAndGaming: { POLICY_FLAG_REQUIRED: "Choose Yes or No." },
  allowsPharmacy: { POLICY_FLAG_REQUIRED: "Choose Yes or No." },
  allowsCrypto: { POLICY_FLAG_REQUIRED: "Choose Yes or No." },
  allowsForeignLanguage: { POLICY_FLAG_REQUIRED: "Choose Yes or No." },
  sponsoredContentMarking: { BOOLEAN_REQUIRED: "Choose Yes or No." },
  writingEnabled: { WRITING_FIELDS_REQUIRE_ADDON: "Clear the writing settings or enable the writing add-on." },
  writingPriceCents: {
    INVALID_WRITING_PRICE: "Enter a valid writing price and draft-stage prices.",
    WRITING_STAGES_MUST_EQUAL_PRICE: "The first and final draft prices must add up to the writing price.",
  },
  writingTurnaroundDays: { INVALID_TURNAROUND: "Enter a whole number of writing turnaround days from 1 to 365." },
  commercialSource: { INVALID_SOURCE: "Choose a supported listing source." },
  supplierId: {
    SUPPLIER_REQUIRED: "Assign an available source supplier.",
    PLATFORM_SOURCE_MUST_NOT_HAVE_SOURCE_SUPPLIER: "Clear the source supplier for a platform-owned listing.",
  },
  fulfillmentSupplierId: {
    FULFILLMENT_SUPPLIER_REQUIRED: "Assign the source supplier as the fulfillment supplier.",
    SUPPLIER_MISMATCH: "Choose the same supplier for source and fulfillment.",
    INVALID_FULFILLMENT_CONTACT: "Review the fulfillment supplier selection.",
  },
  topicPermissions: {
    TOPIC_FLAGS_MUST_BE_REVIEWED: "Choose Yes or No for sports and gaming, pharmacy, crypto, and foreign language.",
  },
  buyerCopy: {
    HIDDEN_WEBSITE_ADDRESS_IN_BUYER_COPY: "The title, description, or buyer requirements contains a website address while this listing hides its URL. Remove the address from customer-facing text or deliberately enable URL visibility in the listing editor.",
  },
};

/** Turn trusted server validation codes into safe, actionable staff copy. Never echo listing values or raw codes. */
export function describeListingPublishBlockers(errors: ListingValidationError[]): ListingPublishBlocker[] {
  const seen = new Set<string>();
  const blockers: ListingPublishBlocker[] = [];
  for (const error of errors) {
    const field = Object.hasOwn(fieldLabels, error.field) ? error.field : "listing";
    const key = `${field}\u0000${error.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = fieldLabels[field] ?? "Listing details";
    const message = fieldMessages[field]?.[error.code] ?? "Review this listing detail before publishing.";
    blockers.push({ field, label, message });
  }
  return blockers;
}
