import "server-only";
import { connection } from "next/server";
import { headers } from "next/headers";
import { auditRequestFromHeaders } from "./events";
import type { PageViewRequest } from "./view";

/**
 * Call once in a Server Component page before it reads data that it audits as a view, and pass
 * the result to `auditPageView()` (or to the service that writes the entry). Two rules, both
 * about writing exactly one entry per real view (issue #314):
 *
 * 1. Wait for `connection()`. With Partial Prefetching (issue #70) Next renders the page body
 *    twice for one request: the response and an embedded runtime prefetch render with the same
 *    cookies and headers (the prefetch render is what `<Link>` prefetches too). React cache()
 *    does not span the two, so both ran the audit write. `connection()` never resolves in a
 *    prefetch or prerender render, so only the render that answers the real request goes on.
 *    It is called before the transaction opens, so a hanging prefetch render holds no
 *    database connection.
 * 2. A render with a `next-action` header may be the refresh after a Server Action (the action
 *    called revalidatePath and Next re-rendered the page in the same round trip). The header is
 *    client-controlled and the request method is not readable here, so the flag is only a hint:
 *    `auditPageView()` skips the entry only if the same actor already viewed the same record
 *    within a short window. A forged or replayed request for a record never opened is logged.
 *    src/proxy.ts also drops the header from non-POST requests.
 */
export async function beginPageView(): Promise<PageViewRequest> {
  await connection();
  const h = await headers();
  return { ...auditRequestFromHeaders(h), serverAction: h.has("next-action") };
}
