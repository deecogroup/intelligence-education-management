import { z } from "zod";
import { STAFF_ROLES } from "./schema";

/**
 * Who is asking, for which center, and where they may look. Built once per request by the
 * auth layer (issue #5) from the subdomain and the session; passed to withTenant().
 *
 * - tenantId: always required (resolved from the subdomain).
 * - userId and role: null only before sign-in (e.g. the login lookup); otherwise both set.
 * - branchIds: branches the user may access. For owners, all branches of the tenant.
 */
export const requestContextSchema = z
  .object({
    tenantId: z.uuid(),
    userId: z.uuid().nullable(),
    role: z.enum(STAFF_ROLES).nullable(),
    branchIds: z.array(z.uuid()),
  })
  .refine((c) => (c.userId === null) === (c.role === null), {
    message: "userId and role must both be set or both be null",
  });

export type RequestContext = z.infer<typeof requestContextSchema>;

/** Transaction-local Postgres settings read by the RLS helper functions (drizzle/0001). */
export function contextSettings(ctx: RequestContext): Record<string, string> {
  const c = requestContextSchema.parse(ctx);
  return {
    "app.tenant_id": c.tenantId,
    "app.user_id": c.userId ?? "",
    "app.role": c.role ?? "",
    "app.branch_ids": [...new Set(c.branchIds)].join(","),
  };
}
