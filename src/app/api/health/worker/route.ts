// Worker health for an uptime monitor (issue #183 AC2). The worker completes the `message.sweep`
// job every minute; this is healthy while the last completion is younger than
// WORKER_HEALTH_MAX_AGE_SECONDS (default 180). Public and tenant-free: a status and an age in
// seconds, nothing else. 503 also when the database cannot be read.
import { connection } from "next/server";
import { workerHeartbeatAgeSeconds } from "@/db";
import { env } from "@/lib/env";

export async function GET() {
  await connection(); // never prerendered at build time
  const maxAge = env().WORKER_HEALTH_MAX_AGE_SECONDS;
  let age: number | null = null;
  try {
    age = await workerHeartbeatAgeSeconds();
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const ok = age !== null && age <= maxAge;
  return Response.json(
    { status: ok ? "ok" : "stale", lastHeartbeatSecondsAgo: age === null ? null : Math.round(age) },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
