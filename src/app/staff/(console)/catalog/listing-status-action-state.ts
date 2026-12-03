import type { ListingPublishBlocker } from "@/modules/catalog/publish-feedback";

export type ListingStatusActionState = {
  result: "success" | "error" | null;
  message: string;
  listingId?: string;
  requirements?: ListingPublishBlocker[];
};
