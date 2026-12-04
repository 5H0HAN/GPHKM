"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaffAccess } from "@/server/auth/staff";
import { logSafeFailure } from "@/server/observability/safe-log";
import { LISTING_CATEGORY_NAMES, LISTING_LANGUAGES, LISTING_LINK_TYPES, LISTING_LINK_VALIDITIES } from "@/modules/catalog/taxonomy";
import type { ListingTerms } from "@/modules/catalog/domain";
import { createDraftListing, ListingPublishValidationError, setListingCustomerPriority, transitionListing, updateListing } from "@/server/catalog/admin";
import { describeListingPublishBlockers } from "@/modules/catalog/publish-feedback";
import type { ListingStatus } from "@/modules/catalog/domain";
import type { ListingStatusActionState } from "./listing-status-action-state";

function value(form: FormData, key: string): string {
  const entry = form.get(key);
  return typeof entry === "string" ? entry.trim() : "";
}

function dollars(value: string): number | null {
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Math.round(Number(value) * 100);
  return Number.isSafeInteger(amount) ? amount : null;
}

function flag(form: FormData, key: string): boolean | null {
  const raw = value(form, key);
  return raw === "yes" ? true : raw === "no" ? false : null;
}

function listingTerms(form: FormData): ListingTerms | null {
  const price = dollars(value(form, "retailPrice"));
  const writingEnabled = value(form, "writingEnabled") === "yes";
  const writingPrice = writingEnabled ? dollars(value(form, "writingPrice")) : null;
  const firstDraft = writingEnabled ? dollars(value(form, "writingFirstDraft")) : null;
  const finalDraft = writingEnabled ? dollars(value(form, "writingFinalDraft")) : null;
  const categories = form.getAll("categories").filter((part): part is string => typeof part === "string").map((part) => part.trim()).filter(Boolean);
  const language = value(form, "primaryLanguage");
  const linkType = value(form, "linkType");
  const linkValidity = value(form, "linkValidity");
  if (!LISTING_LANGUAGES.includes(language as never) || !LISTING_LINK_TYPES.includes(linkType as never)
    || !LISTING_LINK_VALIDITIES.includes(linkValidity as never)
    || categories.length < 1 || categories.length > 7 || !categories.every((category) => LISTING_CATEGORY_NAMES.includes(category as never))) return null;
  return {
    title: value(form, "title"), description: value(form, "description"), websiteUrl: value(form, "websiteUrl"),
    countryCode: value(form, "countryCode").toUpperCase(), primaryLanguage: language as ListingTerms["primaryLanguage"],
    categories: categories as ListingTerms["categories"], retailPriceCents: price ?? -1,
    linkType: linkType as ListingTerms["linkType"], linkValidity: linkValidity as ListingTerms["linkValidity"],
    turnaroundDays: Number(value(form, "turnaroundDays")), allowsSportsAndGaming: flag(form, "allowsSportsAndGaming"),
    allowsPharmacy: flag(form, "allowsPharmacy"), allowsCrypto: flag(form, "allowsCrypto"),
    allowsForeignLanguage: flag(form, "allowsForeignLanguage"), sponsoredContentMarking: value(form, "sponsoredContentMarking") === "yes",
    writingEnabled, writingPriceCents: writingPrice,
    writingTurnaroundDays: writingEnabled ? Number(value(form, "writingTurnaroundDays")) : null,
    writingFirstDraftCents: firstDraft, writingFinalDraftCents: finalDraft,
    buyerRequirements: value(form, "buyerRequirements") || null,
  };
}

export async function createListingAction(form: FormData) {
  const requestHeaders = await headers();
  try {
    await requireStaffAccess(requestHeaders, "catalog.manage");
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") redirect("/staff/sign-in");
    if (error instanceof Error && error.message === "Forbidden") redirect("/staff");
    throw error;
  }

  const terms = listingTerms(form);
  if (!terms) redirect("/staff/catalog/new?error=invalid-options");
  const source = value(form, "commercialSource");
  const supplierId = value(form, "supplierId") || null;
  let created: { id: string };
  try {
    created = await createDraftListing(requestHeaders, { terms, commercialSource: source as "PLATFORM_OWNED" | "SUPPLIER_SOURCED", supplierId: source === "SUPPLIER_SOURCED" ? supplierId : null, fulfillmentSupplierId: value(form, "fulfillmentSupplierId") || null, urlVisibleWithoutRecharge: value(form, "urlVisibleWithoutRecharge") === "yes" });
  } catch {
    redirect("/staff/catalog/new?error=invalid-or-not-authorized");
  }
  redirect(`/staff/catalog?created=${created.id}`);
}

export async function editListingAction(form: FormData) {
  const id = value(form, "id");
  const expectedRevision = Number(value(form, "expectedRevision"));
  const terms = listingTerms(form);
  const source = value(form, "commercialSource");
  if (!terms || (source !== "PLATFORM_OWNED" && source !== "SUPPLIER_SOURCED")) redirect(`/staff/catalog/${encodeURIComponent(id)}/edit?error=invalid`);
  try {
    await updateListing(await headers(), {
      id, expectedRevision, terms, commercialSource: source,
      supplierId: source === "SUPPLIER_SOURCED" ? value(form, "supplierId") || null : null,
      fulfillmentSupplierId: value(form, "fulfillmentSupplierId") || null,
      urlVisibleWithoutRecharge: value(form, "urlVisibleWithoutRecharge") === "yes",
      reason: value(form, "reason"),
    });
  } catch {
    redirect(`/staff/catalog/${encodeURIComponent(id)}/edit?error=save-failed`);
  }
  redirect(`/staff/catalog?updated=1`);
}

export async function transitionListingAction(_state: ListingStatusActionState, form: FormData): Promise<ListingStatusActionState> {
  const id = form.get("id");
  const status = form.get("status");
  const validStatuses: ListingStatus[] = ["DRAFT", "REVIEW", "LIVE", "PAUSED", "ARCHIVED"];
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id) || typeof status !== "string" || !validStatuses.includes(status as ListingStatus)) {
    return { result: "error", message: "That status request was invalid. Refresh the catalog and try again." };
  }
  try {
    await transitionListing(await headers(), id, status as ListingStatus);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") redirect("/staff/sign-in");
    if (error instanceof Error && error.message === "Forbidden") {
      return { result: "error", message: "You do not have permission to change listing statuses." };
    }
    if (error instanceof ListingPublishValidationError) {
      logSafeFailure("catalog_listing_status_transition_failed", error, randomUUID(), { reasonCode: "publish-requirements" });
      return {
        result: "error", message: "This listing is not ready to publish. Complete these checks:", listingId: id,
        requirements: describeListingPublishBlockers(error.validationErrors),
      };
    }
    const reason = error instanceof Error && error.message === "Listing is not ready to publish" ? "publish-requirements"
      : error instanceof Error && error.message === "Invalid listing transition" ? "invalid-transition"
        : error instanceof Error && error.message === "Listing is incomplete" ? "listing-incomplete"
          : error instanceof Error && error.message === "Listing unavailable" ? "listing-unavailable" : "transition-failed";
    logSafeFailure("catalog_listing_status_transition_failed", error, randomUUID(), { reasonCode: reason });
    const message = reason === "publish-requirements" ? "Review the listing requirements before publishing."
      : reason === "invalid-transition" ? "The listing status changed before this action completed. Refresh and try again."
        : reason === "listing-incomplete" ? "This listing needs its website or sourcing details completed first."
          : reason === "listing-unavailable" ? "This listing is no longer available. Refresh the catalog."
            : "The listing status could not be changed. Refresh and try again.";
    return { result: "error", message };
  }
  revalidatePath("/staff/catalog");
  const successMessage = status === "ARCHIVED" ? "Listing archived. You can unarchive it from this page."
    : status === "DRAFT" ? "Listing is in Draft. Review it before publishing."
      : status === "REVIEW" ? "Listing sent to review."
        : status === "PAUSED" ? "Listing paused."
          : "Listing is live.";
  return { result: "success", message: successMessage };
}
export async function setListingPinAction(_state: ListingStatusActionState, form: FormData): Promise<ListingStatusActionState> {
  const id = value(form, "id");
  const requestedPin = value(form, "pinned");
  if (!/^[0-9a-f-]{36}$/i.test(id) || (requestedPin !== "true" && requestedPin !== "false")) {
    return { result: "error", message: "That listing priority request was invalid. Refresh the catalog and try again." };
  }
  const pinned = requestedPin === "true";
  try {
    await setListingCustomerPriority(await headers(), id, pinned);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") redirect("/staff/sign-in");
    if (error instanceof Error && error.message === "Forbidden") return { result: "error", message: "You do not have permission to change customer listing priority." };
    const reason = error instanceof Error && error.message === "Only a live listing can be pinned" ? "listing-not-live" : "priority-change-failed";
    logSafeFailure("catalog_listing_priority_change_failed", error, randomUUID(), { reasonCode: reason });
    return { result: "error", message: reason === "listing-not-live" ? "Only a live listing can be pinned." : "The listing priority could not be changed. Refresh and try again." };
  }
  revalidatePath("/staff/catalog");
  revalidatePath("/customer/catalog");
  return { result: "success", message: pinned ? "Listing will appear near the top of the customer marketplace." : "Listing will use the selected customer sort order again." };
}
