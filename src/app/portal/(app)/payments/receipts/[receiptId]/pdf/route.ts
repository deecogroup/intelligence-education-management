import { getTranslations } from "next-intl/server";
import { anonymousContext, withTenant } from "@/db";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { getPortalReceipt, recordPortalReceiptDownload } from "@/features/portal-payments/service";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { makeReceiptLabels } from "@/features/receipts/labels";
import { renderReceiptPdf } from "@/features/receipts/pdf";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requirePortal } from "@/lib/auth/portal";
import { limitPortalReceiptDownload } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";

// Receipt PDF for a family (issue #132 AC2; ADR 0012). Same layout as the staff PDF without the
// "recorded by" line (no staff names, defaults row 121). The child comes from the receipt, never
// from the query string: another family's receipt, a voided or imported payment's, one of a
// student the account may not see tuition for (defaults row 31), another center's and an id that
// is not a UUID all answer the same 404. Each download writes `receipt.downloaded` (actor
// anonymous) in the same transaction that reads the receipt, before the bytes are returned; a
// failed render rolls it back. Each family sign-in may ask for a limited number in a window (#591, ADR
// 0021), counted before the receipt is looked up: past it every id answers the same 429. A money record: private, never cached.
export async function GET(request: Request, { params }: RouteContext<"/portal/payments/receipts/[receiptId]/pdf">) {
  const session = await requirePortal();
  // Consent first (#45), as the pages; child data only while that step is on.
  await requirePortalConsent(session);
  if (!portalTimetableEnabled()) return noStore(errorResponse("not_found"));
  const limited = await limitPortalReceiptDownload(request, session);
  if (limited) return noStore(limited);
  const { receiptId } = await params;
  const t = await getTranslations({ locale: "vi", namespace: "receipt" });
  const tp = await getTranslations({ locale: "vi", namespace: "payments" });
  const labels = makeReceiptLabels(
    (k, v) => t(k as never, v as never),
    (k) => tp(k as never),
  );
  const audit = auditRequestFromHeaders(request.headers);
  const answer = await withTenant(anonymousContext(session.tenantId), async (tx) => {
    const view = await getPortalReceipt(tx, session, receiptId);
    if (!view) return errorResponse("not_found");
    await recordPortalReceiptDownload(tx, session, view, audit);
    const bytes = await renderReceiptPdf(view, labels, { showRecordedBy: false });
    return new Response(Buffer.from(bytes), {
      headers: {
        "content-type": "application/pdf",
        // The receipt number is ASCII (prefix, year, counter): safe in a header.
        "content-disposition": `attachment; filename="${view.receiptNumber.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf"`,
        "cache-control": "private, no-store",
      },
    });
  });
  return noStore(answer);
}

/** Every answer of this route, refusals included, is private and uncached. */
function noStore(res: Response): Response {
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", "private, no-store");
  return res;
}
