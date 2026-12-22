// The seed gives every fake staff user the public SEED_PASSWORD, so it must never run against
// a shared database (staging, production) by accident: anyone could then sign in there.

/** Hosts the seed runs against without asking: this machine and the compose service `db`. */
export const LOCAL_SEED_HOSTS = ["localhost", "127.0.0.1", "::1", "db"] as const;

/**
 * The database hosts the postgres.js driver connects to for a URL, read the way the driver reads
 * them (node_modules/postgres/src/index.js, parseOptions and parseUrl): a comma-separated list as
 * written, else the URL's hostname, else PGHOST, else localhost. The single host must come from
 * the URL parser, not from the text after the first "@": a password may hold an "@". A `?host=`
 * query parameter is NOT a host to the driver (it is passed on as a connection setting), so it is
 * ignored here too. A Unix socket directory (PGHOST with a "/") counts as local.
 */
export function databaseHosts(url: string, pgHost?: string): string[] {
  let authority = url.slice(url.indexOf("://") + 3).split(/[?/]/)[0];
  authority = decodeURIComponent(authority.slice(authority.indexOf("@") + 1));
  // Throws on a URL that cannot be parsed, as the driver does.
  const parsed = new URL(url.replace(authority, authority.split(",")[0]));
  const list = (authority.includes(",") && authority) || parsed.hostname || pgHost || "localhost";
  return list.split(",").map((entry) => {
    const item = entry.trim().toLowerCase();
    if (item.includes("/")) return "localhost";
    const bracketed = /^\[([^\]]*)\]/.exec(item);
    const host = bracketed ? bracketed[1] : item.split(":")[0];
    return host === "" ? "localhost" : host;
  });
}

/** The first host of a connection URL that is not this machine or the compose service, if any. */
export function remoteDatabaseHost(url: string, pgHost?: string): string | undefined {
  return databaseHosts(url, pgHost).find((h) => !(LOCAL_SEED_HOSTS as readonly string[]).includes(h));
}

/**
 * Throws unless the database is local (LOCAL_SEED_HOSTS or a Unix socket) or
 * ALLOW_FAKE_SEED=1 is set. The error names the host but never the URL (it holds a password).
 */
export function assertFakeSeedAllowed(url: string, env: Record<string, string | undefined> = process.env): void {
  if (env.ALLOW_FAKE_SEED === "1") return;
  let host: string | undefined;
  try {
    host = remoteDatabaseHost(url, env.PGHOST);
  } catch {
    throw new Error("Refusing to seed: the database URL cannot be parsed.");
  }
  // Every host the driver may try must be local.
  if (host === undefined) return;
  throw new Error(
    `Refusing to seed database host "${host}": the seed sets a public password on fake staff users. ` +
      `It runs only against ${LOCAL_SEED_HOSTS.join(", ")} or a Unix socket; set ALLOW_FAKE_SEED=1 to override ` +
      "(throwaway databases only, never staging or production).",
  );
}
