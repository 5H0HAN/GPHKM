"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { consentToContentChange, submitContentChangeRequest } from "@/server/orders/content-changes";
import { richArticleHasText } from "@/modules/orders/rich-article";

const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

export async function submitContentChangeAction(form: FormData) {
  const organizationId = field(form, "organizationId");
  const itemId = field(form, "itemId");
  try {
    if (field(form, "articleTextInvalid") === "true") throw new Error("Article is invalid");
    const patch: Record<string, unknown> = {};
    for (const key of ["targetUrl", "anchorText", "articleText", "instructions"]) {
      const value = field(form, key);
      if (form.has(key) && (key === "articleText" ? Boolean(value.trim()) && richArticleHasText(value) : value.trim())) patch[key] = value;
    }
    await submitContentChangeRequest(await headers(), organizationId, itemId, patch);
  } catch { redirect(`/customer/orders?organizationId=${encodeURIComponent(organizationId)}&changeError=1`); }
  redirect(`/customer/orders?organizationId=${encodeURIComponent(organizationId)}&changeSubmitted=1`);
}

export async function consentToContentChangeAction(form: FormData) {
  const organizationId = field(form, "organizationId");
  let recipientReconsent = false;
  try {
    const result = await consentToContentChange(await headers(), organizationId, field(form, "requestId"));
    recipientReconsent = result.purpose === "RECIPIENT_RECONSENT";
  } catch { redirect(`/customer/orders?organizationId=${encodeURIComponent(organizationId)}&changeError=1`); }
  redirect(`/customer/orders?organizationId=${encodeURIComponent(organizationId)}&changeConsented=1${recipientReconsent ? "&recipientConsented=1" : ""}`);
}
