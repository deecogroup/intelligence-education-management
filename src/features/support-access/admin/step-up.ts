// A fresh code from a signed-in support person (ADR 0027 §3, §5), for opening a center: PR 8 passes the
// result to app_support_visit_open(). app_admin_step_up_begin is committed before the code is checked,
// so breaking off the request cannot take the counted attempt back.
import { adminStepUpBegin } from "@/db/support";
import type { Db } from "@/db";
import { verifyTotp } from "@/lib/auth/admin/totp";
import { adminIpKey, adminKeys, type AdminKeys } from "./keys";
import type { AdminSession } from "./session";
import { openSecret, readCode } from "./sign-in";

export type StepUpResult =
  /** Pass all three to app_support_visit_open(), also when `verified` is false: it uses the attempt up. */
  | { outcome: "ok"; attemptId: string; verified: boolean; step: number | null }
  | { outcome: "too_many_attempts" }
  | { outcome: "no_session" };

export async function checkStepUpCode(
  session: Pick<AdminSession, "adminId" | "sessionHash">,
  input: { code: string; ip: string | null },
  options: { db?: Db; keys?: AdminKeys; now?: Date } = {},
): Promise<StepUpResult> {
  const keys = options.keys ?? adminKeys();
  const begin = await adminStepUpBegin(session.sessionHash, adminIpKey(input.ip, keys.hmacKey), options.db);
  if (begin.outcome !== "ok" || !begin.attempt_id) return { outcome: begin.outcome === "ok" ? "no_session" : begin.outcome };
  const secret = begin.totp_secret ? openSecret(keys, begin.totp_secret, session.adminId) : null;
  const step = secret ? verifyTotp(secret, readCode(input.code), { now: options.now }) : null;
  return { outcome: "ok", attemptId: begin.attempt_id, verified: step !== null, step };
}
