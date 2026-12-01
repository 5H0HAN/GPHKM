import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { exportSupplierPacketEml } from "@/server/fulfillment/packets";
import { logSafeFailure } from "@/server/observability/safe-log";

import { UnsupportedSupplierPacketPdfTextError } from "@/server/fulfillment/pdf";

export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ packetId: string }> }) {
  try {
    const { packetId } = await context.params;
    const result = await exportSupplierPacketEml(await headers(), packetId, new URL(request.url).searchParams.get("pdf") === "1");
    if (result.heldForReview) return NextResponse.json({ error: "Packet exceeds the 5 MiB cap and is held for staff review." }, { status: 409, headers: { "Cache-Control": "no-store" } });
    return new Response(result.eml, { headers: { "Content-Type": "message/rfc822; charset=utf-8", "Content-Disposition": `attachment; filename="${result.filename}"`, "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UnsupportedSupplierPacketPdfTextError) {
      return NextResponse.json({ error: error.message }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    logSafeFailure("supplier_packet_export_failed", error, randomUUID(), { reasonCode: "EML_EXPORT" });
    return NextResponse.json({ error: "Packet export is unavailable." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
}
