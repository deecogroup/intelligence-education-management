import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { withTenant } from "@/db";
import { makeReceiptLabels } from "@/features/receipts/labels";
import { renderReceiptPdf } from "@/features/receipts/pdf";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { authorize, handleStaffRoute } from "@/lib/permissions";
import { getReceipt, recordReceiptDownload } from "@/modules/records";

// Receipt PDF (issue #85 AC3, AC6; ADR 0012). Owner, branch managers, accountants and sales of the
// receipt's branch (tuition); HR and teachers get 403 (audited) before anything is looked up; a
// receipt of another branch or center, a missing one or an id that is not a UUID is 404. Each
// download writes `receipt.downloaded` in the same transaction that reads the receipt, before the
// bytes are returned; a failed render rolls the entry back. The PDF is a money record: private, no cache.
export async function GET(request: Request, { params }: RouteContext<"/api/receipts/[receiptId]/pdf">) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    authorize(session, "read", "tuition", null, {
      entity: { type: "receipt" },
    });
    const { receiptId } = await params;
    if (!z.uuid().safeParse(receiptId).success) return errorResponse("not_found");
    const limited = await limitUserRequest(request, session.ctx, "receipt_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "receipt" });
    const tp = await getTranslations({ locale: "vi", namespace: "payments" });
    const labels = makeReceiptLabels(
      (k, v) => t(k as never, v as never),
      (k) => tp(k as never),
    );
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const view = await getReceipt(tx, receiptId.toLowerCase());
      if (!view) return errorResponse("not_found");
      await recordReceiptDownload(tx, view, audit);
      const bytes = await renderReceiptPdf(view, labels);
      return new Response(Buffer.from(bytes), {
        headers: {
          "content-type": "application/pdf",
          // The receipt number is ASCII (prefix, year, counter): safe in a header.
          "content-disposition": `attachment; filename="${view.receiptNumber.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf"`,
          "cache-control": "private, no-store",
        },
      });
    });
  });
  return noStore(answer);
}

/** Every answer of this route, refusals included, is private and uncached. */
function noStore(res: Response): Response {
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", "private, no-store");
  return res;
}
