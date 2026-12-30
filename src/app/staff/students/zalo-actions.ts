"use server";

// Zalo linking on the student screens (issue #137, ADR 0029 §6). 0007 order: requireStaff, the flag, zod,
// authorize `zalo_links` on the re-read student row, one withTenant transaction. The wrappers check neither
// permission nor flag; they write their own audit entry. No action returns a Zalo id.
import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { withSystemActor, withTenant, type Tx } from "@/db";
import { zaloLinkingEnabled } from "@/features/zalo-linking/flag";
import { qrPath, type QrPath } from "@/features/zalo-linking/qr";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { env } from "@/lib/env";
import { fail, ok, type Result } from "@/lib/errors";
import { formatDateTime } from "@/lib/format/date";
import { readPortalOrigin } from "@/lib/messaging/queue/portal-link";
import { zaloLinkUrl } from "@/lib/messaging/zalo-link/code";
import { createStaffLinkCode, getLinkCodeState, removeZaloLinks, type LinkCodeState } from "@/lib/messaging/zalo-link/links";
import { authorize, handleStaffAction } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";

const uuid = z.uuid().transform((v) => v.toLowerCase());
const parentInput = z.object({ studentId: uuid, guardianId: uuid });
const stateInput = z.object({ studentId: uuid, codeId: uuid });

type Session = Awaited<ReturnType<typeof requireStaff>>;

/** Runs `fn` when the caller may change the links of this child's parents. */
async function run<I extends { studentId: string }, T>(
  schema: z.ZodType<I>,
  raw: unknown,
  fn: (tx: Tx, input: I, session: Session) => Promise<Result<T>>,
): Promise<Result<T>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!zaloLinkingEnabled()) return fail("not_found");
    const input = schema.safeParse(raw);
    if (!input.success) return fail("validation.invalid");
    return withTenant(session.ctx, async (tx) => {
      // Row security hides a child of another branch or center: "not found" (ADR 0029 §6).
      const [student] = (await tx.execute(
        sql`select branch_id::text as branch_id from student where id = ${input.data.studentId}::uuid`,
      )) as unknown as { branch_id: string }[];
      if (!student) {
        // A role that may never do this is refused (and audited) whatever id it sends.
        authorize(session, "write", "zalo_links");
        return fail("not_found");
      }
      authorize(session, "write", "zalo_links", student.branch_id);
      return fn(tx, input.data, session);
    });
  });
}

export type ZaloCodeView = { codeId: string; code: string; url: string; qr: QrPath; validUntil: string };

/** A new code for the QR dialog. It is returned to this screen only and cannot be read again. */
export async function createZaloLinkCodeAction(raw: unknown): Promise<Result<ZaloCodeView>> {
  let tenantId = "";
  const made = await run(parentInput, raw, async (tx, input, session) => {
    tenantId = session.ctx.tenantId;
    const code = await createStaffLinkCode(tx, input, auditRequestFromHeaders(await headers()));
    if (!code.ok) return code;
    const { timeZone } = await tenantToday({ tx }, tenantId);
    return ok({ codeId: code.data.codeId, code: code.data.code, validUntil: formatDateTime(code.data.expiresAt, timeZone) });
  });
  if (!made.ok) return made;
  // The center's own address is the system actor's to read (0040), so after the staff transaction.
  const origin = await withSystemActor(tenantId, (tx) => readPortalOrigin(tx, env().APP_ROOT_DOMAIN));
  if (!origin) return fail("internal");
  const url = zaloLinkUrl(origin, made.data.code);
  return ok({ ...made.data, url, qr: qrPath(url) });
}

/** What became of the caller's own code; the dialog asks every few seconds. */
export async function getZaloLinkCodeStateAction(raw: unknown): Promise<Result<{ state: LinkCodeState }>> {
  const result = await run(stateInput, raw, async (tx, input) => ok({ state: (await getLinkCodeState(tx, input.codeId)) ?? "expired" }));
  // The badge behind the dialog changes with the link.
  if (result.ok && result.data.state === "linked") revalidatePath("/staff/students", "layout");
  return result;
}

/** Ends every Zalo link and unused code of the parent. */
export async function removeZaloLinkAction(raw: unknown): Promise<Result<{ removed: number }>> {
  const result = await run(parentInput, raw, async (tx, input) =>
    removeZaloLinks(tx, input, auditRequestFromHeaders(await headers())),
  );
  if (result.ok) revalidatePath("/staff/students", "layout");
  return result;
}
