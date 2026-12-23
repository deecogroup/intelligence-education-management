import "server-only";
import { sql } from "drizzle-orm";
import { withTenant, type UserRequestClass } from "@/db";
import { auditRequestFromHeaders, writeAudit } from "@/lib/audit";
import { errorResponse } from "@/lib/errors";
import { getTenantSettings } from "@/lib/settings/read";
import type { SettingKey } from "@/lib/settings/registry";
import type { StaffContext } from "./session";

// Limits on heavy requests per signed-in staff user (issue #575, ADR 0021): imports, the data
// export, report files and receipt PDFs. The counters are in user_request_hit behind
// app_user_request_hit (migration 0170); the limits are the center's `limits.*` settings
// (defaults.md row 417). Call it after the role check and before the heavy work.

const MAX_KEY = {
  import: "limits.import_max",
  data_export: "limits.data_export_max",
  report_download: "limits.report_download_max",
  receipt_download: "limits.receipt_download_max",
} as const satisfies Record<UserRequestClass, SettingKey>;

/**
 * true = go on. Counts one request of the user in its own short transaction, committed before the
 * caller's work, so a failed request counts too. A refused one is not counted; the first refusal of a
 * window writes one `request.rate_limited` audit entry (class and limit only) in the same transaction.
 */
export async function admitUserRequest(
  ctx: StaffContext,
  requestClass: UserRequestClass,
  headers: Pick<Headers, "get">,
  db?: Parameters<typeof withTenant>[2],
): Promise<boolean> {
  return withTenant(
    ctx,
    async (tx) => {
      const maxKey = MAX_KEY[requestClass];
      const limits = await getTenantSettings(tx, [maxKey, "limits.window_minutes"]);
      const maxCount = limits[maxKey];
      const windowMinutes = limits["limits.window_minutes"];
      const [row] = (await tx.execute(
        sql`select app_user_request_hit(${requestClass}, ${maxCount}::int, ${windowMinutes * 60}::int) as outcome`,
      )) as unknown as { outcome: "admitted" | "refused_first" | "refused" }[];
      if (row?.outcome === "refused_first") {
        await writeAudit(tx, {
          action: "request.rate_limited",
          entityType: "app_user",
          entityId: ctx.userId,
          metadata: { requestClass, maxCount, windowMinutes },
          request: auditRequestFromHeaders(headers),
        });
      }
      return row?.outcome === "admitted";
    },
    db,
  );
}

/** For Route Handlers: null = go on, else the 429 `rate_limited` answer (0007 error shape). */
export async function limitUserRequest(
  request: Request,
  ctx: StaffContext,
  requestClass: UserRequestClass,
): Promise<Response | null> {
  return (await admitUserRequest(ctx, requestClass, request.headers)) ? null : errorResponse("rate_limited");
}
