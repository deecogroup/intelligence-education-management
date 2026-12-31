// Pure Host-header parsing for tenant subdomains (issue #4). No I/O, safe to import anywhere.

/**
 * Names that never resolve to a center. The database enforces the same list
 * (tenant_domain CHECK and resolve_tenant()); this copy rejects them before any query.
 */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set(["www", "app", "admin", "api", "mail"]);

/** The reserved name of the platform support host. */
export const ADMIN_SUBDOMAIN = "admin";

/** A single DNS label: [a-z0-9], inner hyphens, at most 63 characters. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export type HostMatch =
  /** `<label>.<root domain>`: look the label up with resolveTenantBySubdomain(). */
  | { kind: "tenant"; subdomain: string }
  /** `admin.<root domain>`, only where this instance serves it (ADR 0027 §4). */
  | { kind: "admin" }
  /** The root domain itself, e.g. `localhost:3000` or `yourapp.com`. */
  | { kind: "apex" }
  /** Never a center. Every reason is answered the same way: "not found". */
  | { kind: "none"; reason: "missing" | "foreign" | "reserved" | "multi-level" | "invalid" };

function splitHostPort(value: string): { hostname: string; port: string | null } {
  const m = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(value);
  if (!m) return { hostname: value, port: null };
  return { hostname: m[1].replace(/\.$/, ""), port: m[2] ?? null };
}

/**
 * Classify a request's Host header against the configured root domain (`APP_ROOT_DOMAIN`).
 *
 * - Case-insensitive; a trailing dot on the host name is ignored.
 * - If the root domain has a port (local: `localhost:3000`), the host must use that port.
 *   If it has none (`yourapp.com`), any port on the host is ignored.
 * - Only one label is allowed in front of the root domain (`a.b.<root>` is not a center).
 * - IP addresses and other domains never match the root domain, so they are "foreign".
 * - `admin` is reserved and "not found" unless `options.admin` (the instance serves the support host).
 */
export function parseTenantHost(host: string | null | undefined, rootDomain: string, options: { admin?: boolean } = {}): HostMatch {
  const raw = host?.trim().toLowerCase();
  if (!raw) return { kind: "none", reason: "missing" };

  const root = splitHostPort(rootDomain.trim().toLowerCase());
  const req = splitHostPort(raw);
  if (!req.hostname || !root.hostname) return { kind: "none", reason: "missing" };
  if (root.port !== null && req.port !== root.port) return { kind: "none", reason: "foreign" };

  if (req.hostname === root.hostname) return { kind: "apex" };

  const suffix = `.${root.hostname}`;
  if (!req.hostname.endsWith(suffix)) return { kind: "none", reason: "foreign" };

  const label = req.hostname.slice(0, -suffix.length);
  if (label.includes(".")) return { kind: "none", reason: "multi-level" };
  if (!LABEL.test(label)) return { kind: "none", reason: "invalid" };
  if (label === ADMIN_SUBDOMAIN && options.admin) return { kind: "admin" };
  if (RESERVED_SUBDOMAINS.has(label)) return { kind: "none", reason: "reserved" };
  return { kind: "tenant", subdomain: label };
}
