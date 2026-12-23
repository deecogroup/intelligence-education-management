// Liveness check for containers and load balancers. Returns no personal data.
// Dynamic on purpose: a prerendered route gets a shared-cache s-maxage header from Next, and a
// liveness answer must never be served from a cache.
import { connection } from "next/server";

export async function GET() {
  await connection(); // never prerendered at build time
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
