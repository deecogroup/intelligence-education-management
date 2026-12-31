// The center owner's side of platform support access (#185, ADR 0027 §9; PR 7): the service behind Settings → support
// access, the owner's notifications and the audit log viewer. Requests are made with the database functions of the
// support login (the admin screens come with PR 8). Committed transactions; ./support-access-helpers.ts cleans up.
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import type { StaffRole } from "@/db/schema";
import { listAuditLog } from "@/features/audit-log/service";
import { listMyNotifications } from "@/features/notifications/service";
import { cancelSupportApproval, decideSupportAccess, endSupportAccess, listSupportAccess } from "@/features/support-access/center/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { A, age, B, cleanUp, connect, createAdmin, maintenance, NO_SUPPORT_LOGIN, open, request, signIn, viewOpen, type Admin } from "./support-access-helpers";
import { dbTestEnv } from "./load-env";

const ctxOf = (t: typeof A, role: StaffRole = "owner") => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};

describe.skipIf(NO_SUPPORT_LOGIN)("platform support access, the center owner's screens", () => {
  let c: { app: postgres.Sql; owner: postgres.Sql; support: postgres.Sql };
  let database: ReturnType<typeof createDb>;
  let admin: Admin;
  let session: string;
  beforeAll(() => {
    c = { app: connect("app"), owner: connect("owner"), support: connect("support", 5) };
    database = createDb(dbTestEnv().DATABASE_URL!, { max: 2 });
  });
  beforeEach(async () => {
    await cleanUp(c.owner);
    admin = await createAdmin(c.owner, c.support);
    session = await signIn(c.owner, c.support, admin);
  });
  afterAll(async () => {
    await cleanUp(c.owner);
    // Reading the log writes an entry of its own (committed here): left behind, it breaks audit-log-service's count.
    await maintenance(c.owner, (q) => q`delete from audit_log where tenant_id = ${A.id} and action = 'audit_log.viewed' and data->>'from' = '2000-01-01'`);
    await database.close();
    await Promise.all(Object.values(c).map((s) => s.end({ timeout: 5 })));
  });

  const run = <T>(ctx: PermissionContext, fn: (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<T>) =>
    withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn, database.db);
  const owner = ctxOf(A);
  const list = (ctx: PermissionContext = owner) => run(ctx, (tx) => listSupportAccess(tx, ctx));
  const decide = (id: string, decision: string, ctx: PermissionContext = owner) => run(ctx, (tx) => decideSupportAccess(tx, ctx, { id, decision }));
  const cancel = (id: string, ctx: PermissionContext = owner) => run(ctx, (tx) => cancelSupportApproval(tx, ctx, { id }));
  const end = (id: string, ctx: PermissionContext = owner) => run(ctx, (tx) => endSupportAccess(tx, ctx, { id }));
  const notices = async () => {
    const r = await run(owner, (tx) => listMyNotifications(tx, owner));
    return r.ok ? r.data.items.filter((i) => i.kind.startsWith("support.")) : [];
  };
  const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error!.code);
  const refused = { ok: false, error: { code: "support_access.not_possible" } };

  it("shows a request, approves it, shows the open visit with its screens and ends it", async () => {
    const { id } = await request(c.support, session);
    expect(await list()).toEqual([
      expect.objectContaining({ id, state: "requested", supportCode: admin.code, reasonCode: "delivery", reasonText: "Kiểm tra tin nhắn mẫu", minutes: 30, screens: [], openedAt: null }),
    ]);
    expect(await notices()).toEqual([expect.objectContaining({ kind: "support.requested", support: { supportCode: admin.code, minutes: 30 } })]);
    expect(await decide(id, "approved")).toEqual({ ok: true, data: null });
    expect((await list())[0]).toMatchObject({ state: "approved", decision: "approved" });
    expect(await decide(id, "declined")).toMatchObject(refused);
    expect((await open(c.owner, c.support, admin, session, id)).outcome).toBe("ok");
    await viewOpen(c.support, session, id, "delivery");
    const [visit] = await list();
    expect(visit).toMatchObject({ state: "open", screens: [{ view: "delivery", at: expect.any(Date) }] });
    expect(visit!.expiresAt!.getTime() - visit!.openedAt!.getTime()).toBe(30 * 60_000);
    expect(await cancel(id)).toMatchObject(refused);
    expect(await end(id)).toEqual({ ok: true, data: null });
    expect((await list())[0]).toMatchObject({ state: "ended", endReason: "owner_ended" });
    expect(await end(id)).toMatchObject(refused);
    // The owner who ended it is not told again.
    expect((await notices()).map((n) => n.kind).sort()).toEqual(["support.opened", "support.requested"]);

    const log = await listAuditLog(owner, { from: "2000-01-01", to: "2999-12-31", userId: null, action: null, branchId: null }, null, 200, { request: { ip: null, userAgent: null, requestId: null } });
    const mine = log.rows.filter((r) => r.entityId === id);
    expect(mine.map((r) => r.action)).toEqual(["support.ended", "support.viewed", "support.opened", "support.approved", "support.requested"]);
    expect(mine[1]).toMatchObject({ actor: { type: "platform", supportCode: admin.code }, supportView: "delivery" });
    expect(mine[3]!.actor).toMatchObject({ type: "user" });
  });

  it("declines, and cancels an approval before the visit is opened", async () => {
    const first = (await request(c.support, session)).id;
    expect(code(await decide(first, "declined"))).toBe("ok");
    const second = (await request(c.support, session)).id;
    expect(await cancel(second)).toMatchObject(refused);
    await decide(second, "approved");
    expect(code(await cancel(second))).toBe("ok");
    expect((await open(c.owner, c.support, admin, session, second)).outcome).toBe("not_possible");
    expect((await list()).map((i) => i.state)).toEqual(["approval_cancelled", "declined"]);
  });

  it("refuses a step on a request that lapsed", async () => {
    const { id } = await request(c.support, session);
    await age(c.owner, id, "24 hours");
    expect(await decide(id, "approved")).toMatchObject(refused);
    expect((await list())[0]!.state).toBe("lapsed");
  });

  it("answers another center's owner 'not found' and shows them nothing", async () => {
    const { id } = await request(c.support, session);
    const other = ctxOf(B);
    for (const result of [await decide(id, "approved", other), await cancel(id, other), await end(id, other)]) expect(code(result)).toBe("not_found");
    expect(await list(other)).toEqual([]);
    expect((await list())[0]!.state).toBe("requested");
  });

  it.each(["branch_manager", "accountant", "hr", "sales", "teacher"] as const)("refuses the %s", async (role) => {
    const { id } = await request(c.support, session);
    const staff = ctxOf(A, role);
    for (const step of [() => list(staff), () => decide(id, "approved", staff), () => cancel(id, staff), () => end(id, staff)]) await expect(step()).rejects.toBeInstanceOf(ForbiddenError);
    expect((await list())[0]!.state).toBe("requested");
  });

  it("refuses a malformed step", async () => {
    expect(code(await decide("x", "approved"))).toBe("validation.invalid");
    expect(code(await decide("00000000-0000-4000-8000-000000000000", "maybe"))).toBe("validation.invalid");
    expect(code(await decide("00000000-0000-4000-8000-000000000000", "approved"))).toBe("not_found");
  });
});
