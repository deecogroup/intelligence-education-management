import "server-only";
import { cookies } from "next/headers";
import { env } from "@/lib/env";

// The branch switcher's choice (issue #6). Same attributes as the session cookie (0004 §2):
// host-only, HttpOnly, SameSite=Lax; `__Host-` and Secure unless AUTH_INSECURE_DEV_COOKIE=1.
// Holds "all" or a branch id, nothing else; always re-validated against the session's
// branches (branch-scope.ts), so editing it never widens access.

export const BRANCH_COOKIE = "__Host-iem_branch";
export const DEV_BRANCH_COOKIE = "iem_branch";
/** Kept as long as the longest session (0004: 30 days absolute). */
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

function options() {
  const insecure = env().AUTH_INSECURE_DEV_COOKIE;
  return {
    name: insecure ? DEV_BRANCH_COOKIE : BRANCH_COOKIE,
    httpOnly: true,
    secure: !insecure,
    sameSite: "lax" as const,
    path: "/",
  };
}

export async function readBranchCookie(): Promise<string | null> {
  return (await cookies()).get(options().name)?.value ?? null;
}

/** Server Actions only. */
export async function setBranchCookie(value: string): Promise<void> {
  const { name, ...attributes } = options();
  (await cookies()).set(name, value, { ...attributes, maxAge: MAX_AGE_SECONDS });
}

/** Server Actions only (sign-in and sign-out), so the next user starts from the default. */
export async function clearBranchCookie(): Promise<void> {
  const { name, ...attributes } = options();
  (await cookies()).set(name, "", { ...attributes, maxAge: 0 });
}
