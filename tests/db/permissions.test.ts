// Role × branch checks (issue #6) against a real database, as the APP role:
// - the session context carries role and branches from user_branch, and can() on it matches
//   the seed's assignments;
// - can() agrees with the tuition RLS helpers for every seed user and branch;
// - a denial becomes 403 and a `permission.denied` audit entry written in its own
//   transaction, kept even when the request's own transaction rolls back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { UnauthenticatedError } from "@/lib/auth/current";
import { allowedBranchIds } from "@/lib/auth/session";
import { forbiddenResponse } from "@/lib/permissions/deny";
import { handleStaffRoute } from "@/lib/permissions/entry";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { requireBranchAccess } from "@/lib/permissions/branch-scope";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const userOf = (t: T, role: StaffRole) => t.users.find((u) => u.role === role)!;

let app: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<R>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<R[]> {
  return (await db.execute(query)) as unknown as R[];
}

/** The context the session lookup builds for a seed user (session.ts allowedBranchIds). */
async function sessionCtx(t: T, role: StaffRole): Promise<RequestContext & PermissionContext> {
  const u = userOf(t, role);
  const pre: RequestContext = { tenantId: t.id, userId: u.id, role, branchIds: [] };
  const branchIds = await withTenant(pre, (tx) => allowedBranchIds(tx, u.id, role), app.db);
  return { tenantId: t.id, userId: u.id, role, branchIds };
}

const ownerCtx = (t: T): RequestContext => ({
  tenantId: t.id,
  userId: userOf(t, "owner").id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});

type AuditRow = {
  tenant_id: string;
  branch_id: string | null;
  actor_type: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  data: Record<string, unknown> | null;
  request_id: string | null;
};

const deniedEntries = (t: T, requestId: string) =>
  withTenant(
    ownerCtx(t),
    (tx) =>
      rows<AuditRow>(
        tx,
        sql`select * from audit_log where action = 'permission.denied' and request_id = ${requestId}`,
      ),
    app.db,
  );

const ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];

describe("the session context", () => {
  it("has the seed's branches per role (owner: every branch)", async () => {
    const [b1, b2] = A.branches.map((b) => b.id);
    expect((await sessionCtx(A, "owner")).branchIds.sort()).toEqual([b1, b2].sort());
    expect((await sessionCtx(A, "branch_manager")).branchIds).toEqual([b1]);
    expect((await sessionCtx(A, "sales")).branchIds).toEqual([b2]);
    expect((await sessionCtx(A, "teacher")).branchIds.sort()).toEqual([b1, b2].sort());
  });

  it("can() refuses a branch the user is not assigned to, and other centers' branches", async () => {
    const [b1, b2] = A.branches.map((b) => b.id);
    const sales = await sessionCtx(A, "sales");
    expect(can(sales, "write", "import", b2)).toBe(true);
    expect(can(sales, "write", "import", b1)).toBe(false);
    const owner = await sessionCtx(A, "owner");
    for (const b of B.branches) expect(can(owner, "read", "tuition", b.id)).toBe(false);
  });
});

describe("can() agrees with the database's tuition helpers", () => {
  const branchesOf = (t: T) => [...t.branches.map((b) => b.id), ...B.branches.map((b) => b.id)];

  it.each(ROLES)("%s", async (role) => {
    const ctx = await sessionCtx(A, role);
    for (const branchId of branchesOf(A)) {
      const [db] = await withTenant(
        ctx,
        (tx) =>
          rows<{ read: boolean; write: boolean }>(
            tx,
            sql`select app_can_read_tuition(${branchId}::uuid) as read, app_can_write_tuition(${branchId}::uuid) as write`,
          ),
        app.db,
      );
      expect({ role, branchId, read: can(ctx, "read", "tuition", branchId) }).toEqual({ role, branchId, read: db.read });
      expect({ role, branchId, write: can(ctx, "write", "tuition", branchId) }).toEqual({ role, branchId, write: db.write });
    }
  });
});

describe("403 and the permission.denied audit entry", () => {
  it("a denied role: 403 { error: { code } } and an entry with key, role, actor, request", async () => {
    const ctx = await sessionCtx(A, "teacher");
    const requestId = `perm-${randomUUID()}`;
    let err: ForbiddenError | undefined;
    try {
      authorize(ctx, "write", "import", undefined, { entity: { type: "import_job" } });
    } catch (e) {
      err = e as ForbiddenError;
    }
    expect(err).toBeInstanceOf(ForbiddenError);
    const res = await forbiddenResponse(err!, { requestId, ip: "203.0.113.7", userAgent: "vitest" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });

    const [entry, ...more] = await deniedEntries(A, requestId);
    expect(more).toHaveLength(0);
    expect(entry).toMatchObject({
      tenant_id: A.id,
      branch_id: null,
      actor_type: "user",
      actor_user_id: ctx.userId,
      entity_type: "import_job",
      entity_id: null,
      data: { permission: "import.write", role: "teacher" },
    });
  });

  it("a branch outside the list: 403, the branch stored when it is the center's", async () => {
    const ctx = await sessionCtx(A, "sales");
    const other = A.branches[0].id; // sales of A works at branch 2 only
    const requestId = `perm-${randomUUID()}`;
    const res = await handleStaffRoute(
      new Request("http://mau-a.localhost/api/x", { headers: { "user-agent": "vitest" } }),
      async () => {
        requireBranchAccess(ctx, other, "write", "import");
        return new Response("not reached");
      },
    );
    expect(res.status).toBe(403);
    // The entry built from the request's headers has no request id: find it by actor and branch.
    const found = await withTenant(
      ownerCtx(A),
      (tx) =>
        rows<AuditRow>(
          tx,
          sql`select * from audit_log where action = 'permission.denied' and actor_user_id = ${ctx.userId}
              and branch_id = ${other} and data->>'permission' = 'import.write'
              and occurred_at > now() - interval '1 minute'`,
        ),
      app.db,
    );
    expect(found.length).toBeGreaterThanOrEqual(1);
    expect(found[0]).toMatchObject({ entity_type: "branch", entity_id: other });

    // Another center's branch id is refused too, and never stored.
    const foreign = B.branches[0].id;
    let err: ForbiddenError | undefined;
    try {
      requireBranchAccess(ctx, foreign, "read", "branches");
    } catch (e) {
      err = e as ForbiddenError;
    }
    await forbiddenResponse(err!, { requestId });
    const [entry] = await deniedEntries(A, requestId);
    expect(entry).toMatchObject({ branch_id: null, data: { permission: "branches.read", role: "sales" } });
  });

  it("the entry is kept when the request's own transaction rolls back", async () => {
    const ctx = await sessionCtx(A, "hr");
    const requestId = `perm-${randomUUID()}`;
    const branchId = A.branches[0].id;
    await expect(
      withTenant(
        ctx,
        async () => {
          try {
            authorize(ctx, "read", "tuition", branchId);
          } catch (e) {
            if (e instanceof ForbiddenError) await forbiddenResponse(e, { requestId });
            throw e;
          }
        },
        app.db,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const [entry] = await deniedEntries(A, requestId);
    expect(entry).toMatchObject({
      branch_id: branchId,
      actor_user_id: ctx.userId,
      data: { permission: "tuition.read", role: "hr" },
    });
  });

  it("is written in the user's own center only", async () => {
    const ctx = await sessionCtx(A, "teacher");
    const requestId = `perm-${randomUUID()}`;
    try {
      authorize(ctx, "read", "commission");
    } catch (e) {
      await forbiddenResponse(e as ForbiddenError, { requestId });
    }
    expect(await deniedEntries(A, requestId)).toHaveLength(1);
    expect(await deniedEntries(B, requestId)).toHaveLength(0);
  });

  it("handleStaffRoute: 401 without a session, other errors are rethrown", async () => {
    const req = new Request("http://mau-a.localhost/api/x");
    const res = await handleStaffRoute(req, async () => {
      throw new UnauthenticatedError();
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: "auth.unauthenticated" } });
    await expect(
      handleStaffRoute(req, async () => {
        throw new Error("bug");
      }),
    ).rejects.toThrow("bug");
  });
});
