// Readiness check for an uptime monitor (issue #183 AC2): the staff app and the portal run in this
// one process, so one answer covers both; the portal sign-in page on a center host is a second
// probe (docs/runbooks/alerts.md). 200 when the database answers, 503 when it does not. Public and
// tenant-free: no data of any kind, only a status.
import { connection } from "next/server";
import { pingDatabase } from "@/db";

export async function GET() {
  await connection(); // never prerendered at build time
  const ok = await pingDatabase();
  return Response.json({ status: ok ? "ok" : "unavailable" }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
