import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { anonymousContext, withTenant, type Tx, type UserRequestClass } from "@/db";
import { auditRequestFromHeaders, writeAudit, type AuditEntry } from "@/lib/audit";
import { errorResponse } from "@/lib/errors";
import { getTenantSettings } from "@/lib/settings/read";
import type { SettingKey } from "@/lib/settings/registry";
import type { PortalSession } from "./portal";
import type { StaffContext } from "./session";

// Limits on heavy requests per signed-in staff user (issue #575, ADR 0021): imports, the data
// export, report files and receipt PDFs. The counters are in user_request_hit behind
// app_user_request_hit (migration 0170); the limits are the center's `limits.*` settings
// (defaults.md row 417). Call it after the role check and before the heavy work.
// A family's receipt PDFs are counted per portal account, with their own limit (issue #591, defaults.md
// row 418, app_portal_request_hit, migration 0171).

const MAX_KEY = {
  import: "limits.import_max",
  data_export: "limits.data_export_max",
  report_download: "limits.report_download_max",
  receipt_download: "limits.receipt_download_max",
} as const satisfies Record<UserRequestClass, SettingKey>;

type DbOption = Parameters<typeof withTenant>[2];
type Outcome = "admitted" | "refused_first" | "refused";
type Login = {
  maxKey: "limits.portal_receipt_download_max" | (typeof MAX_KEY)[UserRequestClass];
  requestClass: UserRequestClass;
  /** The definer call that counts the request. */
  hit: (maxCount: number, windowSeconds: number) => SQL;
  /** Whom the audit entry names: ids only. */
  audit: Pick<AuditEntry, "entityType" | "entityId" | "actor">;
};

/** Reads the limits, counts one request and audits the first refusal of a window, in one transaction. */
async function countRequest(tx: Tx, login: Login, headers: Pick<Headers, "get">): Promise<boolean> {
  const limits = await getTenantSettings(tx, [login.maxKey, "limits.window_minutes"]);
  const maxCount = limits[login.maxKey];
  const windowMinutes = limits["limits.window_minutes"];
  const [row] = (await tx.execute(
    sql`select ${login.hit(maxCount, windowMinutes * 60)} as outcome`,
  )) as unknown as { outcome: Outcome }[];
  if (row?.outcome === "refused_first") {
    await writeAudit(tx, {
      action: "request.rate_limited",
      ...login.audit,
      metadata: { requestClass: login.requestClass, maxCount, windowMinutes },
      request: auditRequestFromHeaders(headers),
    });
  }
  return row?.outcome === "admitted";
}

/**
 * true = go on. Counts one request of the user in its own short transaction, committed before the
 * caller's work, so a failed request counts too. A refused one is not counted; the first refusal of a
 * window writes one `request.rate_limited` audit entry (class and limit only) in the same transaction.
 */
export async function admitUserRequest(
  ctx: StaffContext,
  requestClass: UserRequestClass,
  headers: Pick<Headers, "get">,
  db?: DbOption,
): Promise<boolean> {
  const login: Login = {
    maxKey: MAX_KEY[requestClass],
    requestClass,
    hit: (max, seconds) => sql`app_user_request_hit(${requestClass}, ${max}::int, ${seconds}::int)`,
    audit: { entityType: "app_user", entityId: ctx.userId },
  };
  return withTenant(ctx, (tx) => countRequest(tx, login, headers), db);
}

/** For Route Handlers: null = go on, else the 429 `rate_limited` answer (0007 error shape). */
export async function limitUserRequest(
  request: Request,
  ctx: StaffContext,
  requestClass: UserRequestClass,
): Promise<Response | null> {
  return (await admitUserRequest(ctx, requestClass, request.headers)) ? null : errorResponse("rate_limited");
}

type PortalLogin = Pick<PortalSession, "tenantId" | "portalAccountId">;

/**
 * As admitUserRequest, for one receipt PDF of a signed-in family (#591). Counted per portal account,
 * so signing in again or on a second phone does not start a new budget. `session` must come from
 * requirePortal(): the database cannot check the account against a login (anonymous context).
 */
export async function admitPortalReceiptDownload(
  session: PortalLogin,
  headers: Pick<Headers, "get">,
  db?: DbOption,
): Promise<boolean> {
  const login: Login = {
    maxKey: "limits.portal_receipt_download_max",
    requestClass: "receipt_download",
    hit: (max, seconds) =>
      sql`app_portal_request_hit(${session.portalAccountId}::uuid, 'receipt_download', ${max}::int, ${seconds}::int)`,
    audit: { entityType: "portal_account", entityId: session.portalAccountId, actor: { type: "anonymous" } },
  };
  return withTenant(anonymousContext(session.tenantId), (tx) => countRequest(tx, login, headers), db);
}

/** For the portal's receipt route: null = go on, else the 429 `rate_limited` answer. */
export async function limitPortalReceiptDownload(request: Request, session: PortalLogin): Promise<Response | null> {
  return (await admitPortalReceiptDownload(session, request.headers)) ? null : errorResponse("rate_limited");
}
