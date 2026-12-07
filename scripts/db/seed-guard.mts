// The seed gives every fake staff user the public SEED_PASSWORD, so it must never run against
// a shared database (staging, production) by accident: anyone could then sign in there.

/** Hosts the seed runs against without asking: this machine and the compose service `db`. */
export const LOCAL_SEED_HOSTS = ["localhost", "127.0.0.1", "::1", "db"] as const;

/** The database host a connection URL points at; a Unix socket counts as local. */
export function databaseHost(url: string, pgHost?: string): string {
  const parsed = new URL(url);
  const fromQuery = parsed.searchParams.get("host");
  const host = (fromQuery ?? (parsed.hostname || pgHost || "")).replace(/^\[|\]$/g, "").toLowerCase();
  // No host (default socket) or a socket directory: the database is on this machine.
  if (host === "" || host.startsWith("/")) return "localhost";
  return host;
}

/**
 * Throws unless the database is local (LOCAL_SEED_HOSTS or a Unix socket) or
 * ALLOW_FAKE_SEED=1 is set. The error names the host but never the URL (it holds a password).
 */
export function assertFakeSeedAllowed(url: string, env: Record<string, string | undefined> = process.env): void {
  if (env.ALLOW_FAKE_SEED === "1") return;
  let host: string;
  try {
    host = databaseHost(url, env.PGHOST);
  } catch {
    throw new Error("Refusing to seed: the database URL cannot be parsed.");
  }
  if ((LOCAL_SEED_HOSTS as readonly string[]).includes(host)) return;
  throw new Error(
    `Refusing to seed database host "${host}": the seed sets a public password on fake staff users. ` +
      `It runs only against ${LOCAL_SEED_HOSTS.join(", ")} or a Unix socket; set ALLOW_FAKE_SEED=1 to override ` +
      "(throwaway databases only, never staging or production).",
  );
}
