// Audit log writer (issue #12), against a real database as the APP role.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import {
  audit,
  auditPermissionDenied,
  auditSignIn,
  auditSignInFailed,
  auditSignOut,
  containsPersonalData,
  isForbiddenMetadataKey,
  writeAudit,
  type AuditAction,
} from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const ownerA = A.users.find((u) => u.role === "owner")!;
const ownerB = B.users.find((u) => u.role === "owner")!;
const teacherA = A.users.find((u) => u.role === "teacher")!;

const ownerCtx = (t: typeof A): UserContext => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: t.branches.map((b) => b.id),
});
const teacherCtx: RequestContext = {
  tenantId: A.id,
  userId: teacherA.id,
  role: "teacher",
  branchIds: teacherA.branchIds,
};
/** Before sign-in: tenant from the subdomain, no user (0004). */
const anonCtx = (t: typeof A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });

const REQUEST = {
  ip: "203.0.113.9",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.109 Safari/537.36",
  requestId: "req-123",
};

type Row = {
  tenant_id: string;
  branch_id: string | null;
  actor_type: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  data: Record<string, unknown> | null;
  request_id: string | null;
  ip_address: string | null;
  user_agent: string | null;
  occurred_at: Date;
};

let app: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/** Entries with this action and entity id, as seen from `ctx`. */
function entries(ctx: RequestContext, action: AuditAction, entityId: string): Promise<Row[]> {
  return withTenant(
    ctx,
    (tx) => rows<Row>(tx, sql`select * from audit_log where action = ${action} and entity_id = ${entityId}`),
    app.db,
  );
}

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the call to fail");
}

describe("writeAudit inside the caller's transaction", () => {
  it("records tenant, actor, UTC time, IP, user agent, request id, action and entity", async () => {
    const entityId = randomUUID();
    const before = Date.now();
    await withTenant(
      ownerCtx(A),
      (tx) =>
        writeAudit(tx, {
          action: "permission.denied",
          entityType: "branch",
          entityId,
          branchId: A.branches[0].id,
          metadata: { permission: "branch.update" },
          request: REQUEST,
        }),
      app.db,
    );
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r).toMatchObject({
      tenant_id: A.id,
      branch_id: A.branches[0].id,
      actor_type: "user",
      actor_user_id: ownerA.id,
      entity_type: "branch",
      ip_address: "203.0.113.9",
      request_id: "req-123",
      user_agent: REQUEST.userAgent,
      data: { permission: "branch.update" },
    });
    // timestamptz: an absolute instant (stored in UTC), not the server's local wall clock.
    const at = new Date(r.occurred_at).getTime();
    expect(at).toBeGreaterThanOrEqual(before - 5_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 5_000);
    const [{ tz }] = await rows<{ tz: string }>(
      app.db,
      sql`select data_type as tz from information_schema.columns where table_name = 'audit_log' and column_name = 'occurred_at'`,
    );
    expect(tz).toBe("timestamp with time zone");
  });

  it("rolls back with the caller's transaction", async () => {
    const entityId = randomUUID();
    await withTenant(
      ownerCtx(A),
      async (tx) => {
        await writeAudit(tx, { action: "permission.denied", entityType: "branch", entityId });
        throw new Error("caller failed");
      },
      app.db,
    ).catch(() => undefined);
    expect(await entries(ownerCtx(A), "permission.denied", entityId)).toHaveLength(0);
  });

  it("refuses a transaction of another tenant than ctx", async () => {
    const message = await pgError(
      withTenant(
        ownerCtx(A),
        (tx) => audit(ownerCtx(B), "permission.denied", "branch", randomUUID(), undefined, { tx }),
        app.db,
      ),
    );
    expect(message).toMatch(/row-level security/);
  });

  it("refuses unknown actions and personal data as entity id", async () => {
    await expect(
      withTenant(
        ownerCtx(A),
        (tx) => writeAudit(tx, { action: "made.up" as AuditAction, entityType: "branch" }),
        app.db,
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(
        ownerCtx(A),
        (tx) => writeAudit(tx, { action: "permission.denied", entityType: "app_user", entityId: "0100123456" }),
        app.db,
      ),
    ).rejects.toThrow(/personal data/);
  });

  it("records a system actor without a user", async () => {
    const entityId = randomUUID();
    await withTenant(
      ownerCtx(A),
      (tx) => writeAudit(tx, { action: "permission.denied", entityType: "tenant", entityId, actor: { type: "system" } }),
      app.db,
    );
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r).toMatchObject({ actor_type: "system", actor_user_id: null });
  });
});

describe("actor, action and user agent constraints", () => {
  it("stores another tenant's user id as an anonymous actor", async () => {
    const [explicit, fromCtx] = [randomUUID(), randomUUID()];
    // Explicit actor: a user id of tenant B in tenant A's transaction.
    await withTenant(
      ownerCtx(A),
      (tx) =>
        writeAudit(tx, {
          action: "permission.denied",
          entityType: "tenant",
          entityId: explicit,
          actor: { type: "user", userId: ownerB.id },
        }),
      app.db,
    );
    // Default actor: a context that (wrongly) carries tenant B's user.
    await audit({ ...ownerCtx(A), userId: ownerB.id }, "permission.denied", "tenant", fromCtx);
    for (const entityId of [explicit, fromCtx]) {
      const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
      expect(r).toMatchObject({ tenant_id: A.id, actor_type: "anonymous", actor_user_id: null });
    }
  });

  it("stores an unknown user id as an anonymous actor", async () => {
    const entityId = randomUUID();
    await audit(ownerCtx(A), "permission.denied", "tenant", entityId, undefined, {
      actor: { type: "user", userId: randomUUID() },
    });
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r).toMatchObject({ actor_type: "anonymous", actor_user_id: null });
  });

  it("defaults to an anonymous actor in the pre-sign-in context", async () => {
    const entityId = randomUUID();
    await withTenant(anonCtx(A), (tx) => writeAudit(tx, { action: "permission.denied", entityType: "tenant", entityId }), app.db);
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r).toMatchObject({ actor_type: "anonymous", actor_user_id: null });
  });

  it("stores no user agent when the request has none, and cuts long ones", async () => {
    const [none, long] = [randomUUID(), randomUUID()];
    await audit(ownerCtx(A), "permission.denied", "tenant", none, undefined, { request: { ip: "203.0.113.9" } });
    await audit(ownerCtx(A), "permission.denied", "tenant", long, undefined, { request: { userAgent: "x".repeat(1000) } });
    expect((await entries(ownerCtx(A), "permission.denied", none))[0].user_agent).toBeNull();
    expect((await entries(ownerCtx(A), "permission.denied", long))[0].user_agent).toHaveLength(256);
  });

  /** Raw insert as the app role, bypassing the writer's own validation. */
  const rawInsert = (actorType: string, actorUserId: string | null, action = "permission.denied", userAgent: string | null = null) =>
    pgError(
      withTenant(
        ownerCtx(A),
        (tx) =>
          tx.execute(sql`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, user_agent)
                         values (${A.id}, ${actorType}, ${actorUserId}, ${action}, 'tenant', ${userAgent})`),
        app.db,
      ),
    );

  it("the database requires a user id for `user` and refuses one for every other actor type", async () => {
    expect(await rawInsert("user", null)).toMatch(/audit_log_actor_user_check/);
    for (const type of ["anonymous", "system"]) {
      expect(await rawInsert(type, ownerA.id)).toMatch(/audit_log_actor_user_check/);
    }
    // `platform` is refused earlier, with or without a user id (0185; platform-actor.test.ts).
    expect(await rawInsert("platform", ownerA.id)).toMatch(/audit_log_no_platform_insert/);
    expect(await rawInsert("robot", null)).toMatch(/audit_log_actor_type_check/);
  });

  it("the database refuses an action outside the list and an oversized user agent", async () => {
    expect(await rawInsert("user", ownerA.id, "made.up")).toMatch(/audit_log_action_check/);
    expect(await rawInsert("user", ownerA.id, "permission.denied", "x".repeat(257))).toMatch(/audit_log_user_agent_check/);
  });
});

describe("sign-in, sign-out and failed sign-in", () => {
  it("auditSignIn records the user as actor, from the pre-sign-in context", async () => {
    const marker = randomUUID();
    await withTenant(
      anonCtx(A),
      (tx) => auditSignIn(anonCtx(A), { userId: ownerA.id, method: "password", request: { ...REQUEST, requestId: marker } }, { tx }),
      app.db,
    );
    const r = (await entries(ownerCtx(A), "auth.sign_in", ownerA.id)).find((x) => x.request_id === marker)!;
    expect(r).toMatchObject({
      tenant_id: A.id,
      actor_type: "user",
      actor_user_id: ownerA.id,
      entity_type: "app_user",
      ip_address: "203.0.113.9",
      user_agent: REQUEST.userAgent,
      data: { method: "password" },
    });
  });

  it("auditSignOut records the signed-in user", async () => {
    const marker = randomUUID();
    await auditSignOut({ ...ownerCtx(A), userId: ownerA.id }, { request: { ...REQUEST, requestId: marker } });
    const r = (await entries(ownerCtx(A), "auth.sign_out", ownerA.id)).find((x) => x.request_id === marker);
    expect(r).toMatchObject({ actor_user_id: ownerA.id, ip_address: "203.0.113.9" });
  });

  it("auditSignInFailed records the reason only, with or without a matching account", async () => {
    const marker = randomUUID();
    await auditSignInFailed(anonCtx(A), {
      userId: ownerA.id,
      reason: "wrong_password",
      method: "password",
      request: { ...REQUEST, requestId: marker },
    });
    await auditSignInFailed(anonCtx(A), {
      userId: null,
      reason: "unknown_account",
      method: "password",
      request: { ...REQUEST, requestId: marker },
    });
    const all = await withTenant(
      ownerCtx(A),
      (tx) => rows<Row>(tx, sql`select * from audit_log where action = 'auth.sign_in_failed' and request_id = ${marker}`),
      app.db,
    );
    expect(all.map((r) => [r.actor_type, r.actor_user_id, r.entity_id, r.data?.reason]).sort()).toEqual(
      [
        ["user", ownerA.id, ownerA.id, "wrong_password"],
        ["anonymous", null, null, "unknown_account"],
      ].sort(),
    );
    expect(all.every((r) => r.user_agent === REQUEST.userAgent && r.data?.userAgent === undefined)).toBe(true);
  });
});

describe("permission denials", () => {
  it("auditPermissionDenied writes its own entry that survives the failed request", async () => {
    const entityId = randomUUID();
    await auditPermissionDenied(teacherCtx, {
      permission: "import.upload",
      entityType: "import_job",
      entityId,
      branchId: A.branches[1].id,
      request: REQUEST,
    });
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r).toMatchObject({
      actor_user_id: teacherA.id,
      branch_id: A.branches[1].id,
      entity_type: "import_job",
    });
    // The branch is the column; it is not repeated in the metadata.
    expect(r.data).toEqual({ permission: "import.upload", role: "teacher" });
  });

  it("stores another tenant's branch id as null instead of failing the request", async () => {
    const entityId = randomUUID();
    await auditPermissionDenied(teacherCtx, {
      permission: "import.upload",
      entityType: "import_job",
      entityId,
      branchId: B.branches[0].id,
      request: REQUEST,
    });
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r.branch_id).toBeNull();
    // Nor is it kept in the metadata, or anywhere else in the row.
    expect(r.data).toEqual({ permission: "import.upload", role: "teacher" });
    expect(JSON.stringify(r)).not.toContain(B.branches[0].id);
  });

  it("ignores client-supplied ids that are not uuids", async () => {
    const marker = randomUUID();
    await auditPermissionDenied(teacherCtx, {
      permission: "import.upload",
      entityType: "import_job",
      entityId: "0100123456",
      branchId: "not-a-branch",
      request: { ...REQUEST, requestId: marker },
    });
    const [r] = await withTenant(
      ownerCtx(A),
      (tx) => rows<Row>(tx, sql`select * from audit_log where request_id = ${marker}`),
      app.db,
    );
    expect(r).toMatchObject({ entity_id: null, branch_id: null });
    expect(JSON.stringify(r.data)).not.toContain("0100");
  });
});

describe("metadata never holds secrets or personal data", () => {
  const BAD = {
    permission: "branch.update",
    password: "hunter2hunter2",
    otp: "123456",
    smsCode: "654321",
    sessionToken: "secret-token-value",
    student: "Nguyễn Văn Mẫu",
    phone: "0100 123 456",
    email: "parent@example.com",
    other: "gọi 0100.123.456",
    nested: { guardianEmail: "x@example.com", list: ["+84 100 123 456"] },
  };
  const LEAKS = ["hunter2", "123456", "654321", "token", "Nguyễn", "0100", "example.com", "100 123"];

  it("outside production, refuses metadata the action does not allow and writes nothing", async () => {
    const entityId = randomUUID();
    await expect(audit(ownerCtx(A), "permission.denied", "app_user", entityId, BAD)).rejects.toThrow(
      /permission\.denied has entries that are not allowed/,
    );
    const message = await audit(ownerCtx(A), "permission.denied", "app_user", entityId, BAD).catch(
      (e: Error) => e.message,
    );
    for (const leak of LEAKS) expect(message).not.toContain(leak);
    expect(await entries(ownerCtx(A), "permission.denied", entityId)).toHaveLength(0);
  });

  it("in production, keeps only allowed keys and stores the number dropped, never their paths", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const entityId = randomUUID();
    await audit(ownerCtx(A), "permission.denied", "app_user", entityId, BAD);
    const [r] = await entries(ownerCtx(A), "permission.denied", entityId);
    expect(r.data).toEqual({ permission: "branch.update", droppedCount: 9 });
    // Server-generated columns (uuids, timestamps) can contain digits like "0100" by chance,
    // so scan only what can carry user-supplied text: the metadata and every other text column.
    const { id, tenant_id, actor_user_id, entity_id, occurred_at, request_id, ...rest } = r as Record<string, unknown>;
    void [id, tenant_id, actor_user_id, entity_id, occurred_at, request_id];
    const stored = JSON.stringify(rest);
    for (const leak of [...LEAKS, "smsCode", "student", "nested"]) expect(stored).not.toContain(leak);
  });

  /** Every key of a stored metadata value, at any depth. */
  function allKeys(value: unknown, out: string[] = []): string[] {
    if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
    else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        out.push(k);
        allKeys(v, out);
      }
    }
    return out;
  }

  /** Every string of a stored metadata value, at any depth. */
  function allStrings(value: unknown, out: string[] = []): string[] {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => allStrings(v, out));
    else if (value !== null && typeof value === "object") Object.values(value).forEach((v) => allStrings(v, out));
    return out;
  }

  it.each([
    ["A", A],
    ["B", B],
  ])("no stored entry of tenant %s has a forbidden metadata key or value, at any depth", async (_name, t) => {
    await audit(ownerCtx(t), "permission.denied", "tenant", randomUUID(), { permission: "branch.update" });
    const stored = await withTenant(
      ownerCtx(t),
      (tx) => rows<{ data: unknown }>(tx, sql`select data from audit_log where data is not null`),
      app.db,
    );
    expect(stored.length).toBeGreaterThan(0);
    const keys = stored.flatMap((r) => allKeys(r.data));
    expect(keys.filter(isForbiddenMetadataKey)).toEqual([]);
    expect(stored.flatMap((r) => allStrings(r.data)).filter(containsPersonalData)).toEqual([]);
  });
});

describe("tenant isolation of audit entries", () => {
  it("tenant B cannot see tenant A's entries", async () => {
    const entityId = randomUUID();
    await audit(ownerCtx(A), "permission.denied", "tenant", entityId);
    expect(await entries(ownerCtx(A), "permission.denied", entityId)).toHaveLength(1);
    expect(await entries(ownerCtx(B), "permission.denied", entityId)).toHaveLength(0);
    const [{ n }] = await withTenant(
      ownerCtx(B),
      (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where tenant_id = ${A.id}`),
      app.db,
    );
    expect(n).toBe(0);
  });

  it("the app role cannot update or delete its own tenant's entries", async () => {
    const entityId = randomUUID();
    await audit(ownerCtx(A), "permission.denied", "tenant", entityId);
    for (const q of [
      sql`update audit_log set action = 'auth.sign_in' where entity_id = ${entityId}`,
      sql`delete from audit_log where entity_id = ${entityId}`,
    ]) {
      expect(await pgError(withTenant(ownerCtx(A), (tx) => tx.execute(q), app.db))).toMatch(/permission denied/);
    }
    expect(await entries(ownerCtx(A), "permission.denied", entityId)).toHaveLength(1);
  });
});
