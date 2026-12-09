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
 * 2. A render inside a Server Action request (`next-action` header: the action called
 *    revalidatePath and Next re-rendered the page in the same round trip) is a refresh after a
 *    write, not a view: `record` is false and the entry is skipped.
 */
export async function beginPageView(): Promise<PageViewRequest> {
  await connection();
  const h = await headers();
  return { ...auditRequestFromHeaders(h), record: !h.has("next-action") };
}
