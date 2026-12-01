import { NextResponse } from "next/server";
import { recoverCustomerStripeWalletTopUp } from "@/server/wallet/topups";
import { LegalAcceptanceRequiredError } from "@/modules/legal/policy";

const MAX_BODY_BYTES = 8_192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error("Invalid request");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Invalid request");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) throw new Error("Invalid request");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("Invalid request"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid request");
  return value as Record<string, unknown>;
}

export async function POST(request: Request) {
  let expectedOrigin: string;
  try { expectedOrigin = new URL(process.env.CUSTOMER_APP_URL ?? "").origin; }
  catch { return NextResponse.json({ error: "Wallet funding is unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } }); }
  if (request.headers.get("origin") !== expectedOrigin) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const body = await readBody(request);
    if (typeof body.organizationId !== "string" || !UUID.test(body.organizationId)
        || typeof body.attemptId !== "string" || !UUID.test(body.attemptId)
        || (body.action !== "resume" && body.action !== "cancel")) throw new Error("Invalid request");
    const result = await recoverCustomerStripeWalletTopUp(request.headers, body.organizationId, body.attemptId, body.action);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message === "Unauthorized" ? 401
      : message === "Forbidden" ? 403
        : error instanceof LegalAcceptanceRequiredError ? 409
        : message === "Invalid request" ? 400
          : message === "Top-up attempt unavailable" ? 404 : 500;
    return NextResponse.json({ error: status >= 500 ? "Wallet top-up could not be recovered. Contact support if this continues." : message }, {
      status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
    });
  }
}
