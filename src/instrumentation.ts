// Runs once when a server process starts, before it answers any request (Next.js
// instrumentation). Checks the configuration so a bad setting stops the server with a clear
// error instead of failing on the first request (ADR 0009 §2: e.g. OTP_CHANNEL=fake on
// production). `next build` does not run it.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { env } = await import("@/lib/env");
  try {
    env();
  } catch (error) {
    // Next.js logs an error thrown here and keeps serving; a misconfigured server must not.
    console.error(`Invalid configuration, server not started: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
