// The seed gives every fake staff user the public SEED_PASSWORD, so it must never run against
// a shared database (staging, production) by accident: anyone could then sign in there.

/** Hosts the seed runs against without asking: this machine and the compose service `db`. */
export const LOCAL_SEED_HOSTS = ["localhost", "127.0.0.1", "::1", "db"] as const;

/**
 * The database hosts the postgres.js driver connects to for a URL, read the way the driver reads
 * them (node_modules/postgres/src/index.js, parseOptions and parseUrl): the host part of the URL
 * (comma-separated for several), else PGHOST, else localhost. A `?host=` query parameter is NOT a
 * host to the driver (it is passed on as a connection setting), so it is ignored here too.
 * A Unix socket directory (a host with a "/") counts as local.
 */
export function databaseHosts(url: string, pgHost?: string): string[] {
  let authority = url.slice(url.indexOf("://") + 3).split(/[?/]/)[0];
  authority = decodeURIComponent(authority.slice(authority.indexOf("@") + 1));
  new URL(url.replace(authority, authority.split(",")[0])); // throws on a URL that cannot be parsed (as the driver does)
  const list = authority !== "" ? authority : pgHost || "localhost";
  return list.split(",").map((entry) => {
    const item = entry.trim().toLowerCase();
    if (item.includes("/")) return "localhost";
    const bracketed = /^\[([^\]]*)\]/.exec(item);
    const host = bracketed ? bracketed[1] : item.split(":")[0];
    return host === "" ? "localhost" : host;
  });
}

/** The first database host of a connection URL (see databaseHosts). */
export function databaseHost(url: string, pgHost?: string): string {
  return databaseHosts(url, pgHost)[0];
}

/**
 * Throws unless the database is local (LOCAL_SEED_HOSTS or a Unix socket) or
 * ALLOW_FAKE_SEED=1 is set. The error names the host but never the URL (it holds a password).
 */
export function assertFakeSeedAllowed(url: string, env: Record<string, string | undefined> = process.env): void {
  if (env.ALLOW_FAKE_SEED === "1") return;
  let hosts: string[];
  try {
    hosts = databaseHosts(url, env.PGHOST);
  } catch {
    throw new Error("Refusing to seed: the database URL cannot be parsed.");
  }
  // Every host the driver may try must be local.
  const host = hosts.find((h) => !(LOCAL_SEED_HOSTS as readonly string[]).includes(h));
  if (host === undefined) return;
  throw new Error(
    `Refusing to seed database host "${host}": the seed sets a public password on fake staff users. ` +
      `It runs only against ${LOCAL_SEED_HOSTS.join(", ")} or a Unix socket; set ALLOW_FAKE_SEED=1 to override ` +
      "(throwaway databases only, never staging or production).",
  );
}
