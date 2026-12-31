// Platform support access in the database (issue #185, migration 0194; ADR 0027 §5-§9, required tests 2-6 and 9): the
// steps of a request and a visit, isolation between centers, visits and support people, read-only with a committed audit
// entry, no personal data. Committed transactions on three logins; ./support-access-helpers.ts cleans up.
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  A, age, asAdmin, asStaff, B, cancelApproval, cleanUp, code, connect, createAdmin, decide, entries, maintenance, NO_SUPPORT_LOGIN, notices, open,
  openVisit, ownerEnd, read, request, setReadContext, signIn, viewOpen, type Admin,
} from "./support-access-helpers";
import { DOWN_0194, REAPPLY_0194, ROLLBACK_0194 } from "./rollback-0194";
import { REAPPLY_0191, ROLLBACK_0191 } from "./rollback-0191";

const ownerOf = (t: typeof A) => t.users.find((u) => u.role === "owner")!;

describe.skipIf(NO_SUPPORT_LOGIN)("platform support access (0194)", () => {
  let c: { app: postgres.Sql; owner: postgres.Sql; support: postgres.Sql };
  let admin: Admin;
  let session: string;
  beforeAll(() => {
    c = { app: connect("app"), owner: connect("owner"), support: connect("support", 5) };
  });
  beforeEach(async () => {
    await cleanUp(c.owner);
    admin = await createAdmin(c.owner, c.support);
    session = await signIn(c.owner, c.support, admin);
  });
  afterAll(async () => {
    await cleanUp(c.owner);
    await Promise.all(Object.values(c).map((s) => s.end({ timeout: 5 })));
  });

  const withdraw = (id: string, s = session) => asAdmin(c.support, s, async (q) => (await q`select app_support_request_withdraw(${id}) as r`)[0].r);
  const visitEnd = (id: string, s = session) => asAdmin(c.support, s, async (q) => (await q`select app_support_visit_end(${id}) as r`)[0].r);
  const list = (s = session) => asAdmin(c.support, s, async (q) => [...(await q`select * from app_support_request_list()`)]);
  const stateOf = async (id: string) => (await list()).find((r) => r.id === id)?.state;
  const setTenant = (t: typeof A, status: string) => c.owner.begin(async (q) => {
    await q`select set_config('app.tenant_id', ${t.id}, true)`;
    await q`update tenant set status = ${status} where id = ${t.id}`;
  });

  describe("steps", () => {
    it("asks, is approved, opens, shows and ends, with every step in the center's log and the owners told", async () => {
      const found = await asAdmin(c.support, session, (q) => q`select * from app_support_center_find(' MAU-A ')`);
      expect([...found]).toEqual([{ tenant_id: A.id, name: expect.any(String), status: "active" }]);
      const { outcome, id } = await request(c.support, session);
      expect(outcome).toBe("ok");
      expect(await decide(c.app, id)).toBe("ok");
      const opened = await open(c.owner, c.support, admin, session, id);
      expect(opened.outcome).toBe("ok");
      expect(await viewOpen(c.support, session, id, "delivery")).toMatchObject({ outcome: "ok" });
      expect(await viewOpen(c.support, session, id, "students")).toEqual({ outcome: "refused", view_id: null });
      expect(await visitEnd(id)).toBe("ok");

      const log = await entries(c.owner, id);
      expect(log.map((e) => [e.action, e.data])).toEqual([
        ["support.requested", { reasonCode: "delivery", minutes: 30 }],
        ["support.approved", null],
        ["support.opened", { expiresAt: opened.expires_at!.toISOString() }],
        ["support.viewed", { view: "delivery" }],
        ["support.refused", { view: null, refusal: "unknown_view" }],
        ["support.ended", { endReason: "support_ended" }],
      ]);
      for (const e of log) {
        expect(e.tenant_id).toBe(A.id);
        expect([e.actor_type, e.actor_user_id, e.platform_admin_id]).toEqual(
          e.action === "support.approved" ? ["user", ownerOf(A).id, null] : ["platform", null, admin.id],
        );
      }
      const told = await notices(c.owner, id);
      expect(told.map((n) => n.kind)).toEqual(["support.requested", "support.opened", "support.ended"]);
      expect(told.every((n) => n.recipient_user_id === ownerOf(A).id)).toBe(true);
    });

    it("opens nothing that is not approved, declined, lapsed, cancelled, withdrawn or opened before", async () => {
      const opened = async (id: string) => (await open(c.owner, c.support, admin, session, id)).outcome;
      const requested = (await request(c.support, session)).id;
      expect([await opened(requested), await decide(c.app, requested, "declined"), await opened(requested)]).toEqual(["not_possible", "ok", "not_possible"]);
      expect([await decide(c.app, requested), await withdraw(requested), await cancelApproval(c.app, requested)]).toEqual(["not_possible", "not_possible", "not_possible"]);

      const lapsed = (await request(c.support, session)).id;
      await decide(c.app, lapsed);
      await age(c.owner, lapsed, "24 hours");
      expect([await opened(lapsed), await stateOf(lapsed), await cancelApproval(c.app, lapsed), await withdraw(lapsed)]).toEqual(["not_possible", "lapsed", "not_possible", "not_possible"]);
      expect((await entries(c.owner, lapsed)).map((e) => e.action)).toEqual(["support.requested", "support.approved"]); // lapsing writes nothing

      const cancelled = (await request(c.support, session)).id;
      expect([await cancelApproval(c.app, cancelled), await decide(c.app, cancelled), await cancelApproval(c.app, cancelled), await opened(cancelled)]).toEqual(["not_possible", "ok", "ok", "not_possible"]);
      expect(await stateOf(cancelled)).toBe("approval_cancelled");

      await cleanUp(c.owner);
      admin = await createAdmin(c.owner, c.support);
      session = await signIn(c.owner, c.support, admin);
      const withdrawn = (await request(c.support, session)).id;
      await decide(c.app, withdrawn);
      expect([await withdraw(withdrawn), await opened(withdrawn), await stateOf(withdrawn)]).toEqual(["ok", "not_possible", "withdrawn"]);
      const once = await openVisit(c, admin, session);
      expect(await opened(once)).toBe("not_possible");
      expect([await withdraw(once), await cancelApproval(c.app, once)]).toEqual(["not_possible", "not_possible"]);
      expect(await opened(crypto.randomUUID())).toBe("not_found");
    });

    it("cancel and open at the same time: exactly one wins", async () => {
      for (let i = 0; i < 3; i++) {
        const { id } = await request(c.support, session, i % 2 ? A.id : B.id);
        await decide(c.app, id, "approved", i % 2 ? A : B);
        const [o, x] = await Promise.all([open(c.owner, c.support, admin, session, id), cancelApproval(c.app, id, i % 2 ? A : B)]);
        expect([o.outcome, x].sort()).toEqual(["not_possible", "ok"]);
        if (o.outcome === "ok") await visitEnd(id);
      }
    });

    it("limits requests per person and center, per center, and to one open at a time, also in parallel", async () => {
      const parallel = await Promise.all(Array.from({ length: 4 }, () => request(c.support, session)));
      expect(parallel.map((r) => r.outcome).sort()).toEqual(["already_open", "already_open", "already_open", "ok"]);
      await withdraw(parallel.find((r) => r.outcome === "ok")!.id);
      for (let i = 0; i < 2; i++) await withdraw((await request(c.support, session)).id);
      expect((await request(c.support, session)).outcome).toBe("too_many_requests");
      expect((await request(c.support, session, B.id)).outcome).toBe("ok"); // another center has its own count
      const others = [];
      for (let i = 0; i < 5; i++) others.push(await signIn(c.owner, c.support, await createAdmin(c.owner, c.support)));
      const more = await Promise.all(others.map((s) => request(c.support, s)));
      expect(more.map((r) => r.outcome).sort()).toEqual(["ok", "ok", "ok", "too_many_requests", "too_many_requests"]); // 6 per center
    });

    it("refuses a bad reason or length, an unknown center and a suspended one, also when opening", async () => {
      const create = (tenant: string, reason: string, text: string, minutes: number) =>
        asAdmin(c.support, session, async (q) => (await q`select outcome from app_support_request_create(${tenant}, ${reason}, ${text}, ${minutes})`)[0].outcome);
      expect(await create(A.id, "curious", "Lý do đủ dài", 30)).toBe("invalid");
      expect(await create(A.id, "other", "   ngắn    ", 30)).toBe("invalid");
      expect(await create(A.id, "other", "Lý do đủ dài", 120)).toBe("invalid");
      expect(await create(crypto.randomUUID(), "other", "Lý do đủ dài", 30)).toBe("center_not_active");
      const { id } = await request(c.support, session);
      await decide(c.app, id);
      await setTenant(A, "suspended");
      try {
        expect(await open(c.owner, c.support, admin, session, id)).toMatchObject({ outcome: "center_not_active" });
        expect(await create(A.id, "other", "Lý do đủ dài", 30)).toBe("center_not_active");
      } finally {
        await setTenant(A, "active");
      }
    });

    it("keeps one visit open per person; the next sign-in ends it, with an entry", async () => {
      const visit = await openVisit(c, admin, session);
      const { id } = await request(c.support, session, B.id);
      await decide(c.app, id, "approved", B);
      expect(await open(c.owner, c.support, admin, session, id)).toMatchObject({ outcome: "other_visit_open" });
      session = await signIn(c.owner, c.support, admin);
      expect((await entries(c.owner, visit)).at(-1)).toMatchObject({ action: "support.ended", data: { endReason: "session_replaced" } });
      expect(await stateOf(id)).toBe("approved"); // a request waits for the next session
      expect(await open(c.owner, c.support, admin, session, id)).toMatchObject({ outcome: "ok" });
      await asAdmin(c.support, session, (q) => q`select app_admin_sign_out()`);
      expect((await entries(c.owner, id)).at(-1)).toMatchObject({ action: "support.ended", data: { endReason: "signed_out" } });
    });

    it("the row itself allows no other step, for the owner's login too", async () => {
      const id = await openVisit(c, admin, session);
      const raw = (set: string) => code(c.owner.begin(async (q) => {
        await q`select set_config('app.tenant_id', ${A.id}, true)`;
        await q.unsafe(`update support_access set ${set} where id = '${id}'`);
      }));
      for (const set of ["expires_at = expires_at + interval '10 minutes'", "minutes = 60", "reason_text = 'Một lý do khác'", "decision = 'declined'",
        "opened_at = null, expires_at = null, opened_session_id = null", "ended_at = expires_at, end_reason = 'owner_ended'", "ended_at = now(), end_reason = 'withdrawn'"]) {
        expect(await raw(set), set).toBe("23514");
      }
      expect(await raw("ended_at = clock_timestamp(), end_reason = 'owner_ended'")).toBe("ok");
      expect(await raw("ended_at = null, end_reason = null")).toBe("23514");
    });
  });

  describe("reading", () => {
    it("shows the center's own figures", async () => {
      const id = await openVisit(c, admin, session);
      const view = async (v: string) => read(c.support, { session, id, viewId: (await viewOpen(c.support, session, id, v)).view_id }, v);
      const [overview] = await view("overview");
      expect(overview).toMatchObject({ subdomain: "mau-a", status: "active", time_zone: "Asia/Ho_Chi_Minh" });
      const expected = await asStaff(c.app, A, async (q) => ({
        classes: (await q`select count(*)::int as n from class`)[0].n,
        staff: (await q`select count(*)::int as n from app_user`)[0].n,
        messages: (await q`select (select count(*) from message where created_at > now() - interval '7 days')::int + (select count(*) from staff_message where created_at > now() - interval '7 days')::int as n`)[0].n,
        imports: (await q`select count(*)::int as n from import_job where kind <> 'payments' and created_at > now() - interval '30 days'`)[0].n,
      }));
      const sum = (rows: unknown, key: string) => (rows as Record<string, number>[]).reduce((n, r) => n + r[key], 0);
      expect((overview.branches as unknown[]).length).toBe(A.branches.length);
      expect({ classes: sum(overview.classes, "count"), staff: sum(overview.staff, "count"), messages: sum(await view("delivery"), "message_count"), imports: (await view("imports")).length }).toEqual(expected);
      expect(expected.classes).toBeGreaterThan(0);
      expect(expected.messages).toBeGreaterThan(0);
      expect(expected.imports).toBeGreaterThan(0);
      expect((overview.active_students as unknown[]).length).toBeGreaterThan(0);
    });

    it("needs a view entry of this visit and this screen, under 30 seconds old", async () => {
      const id = await openVisit(c, admin, session);
      const { view_id: viewId } = await viewOpen(c.support, session, id);
      const ok = { session, id, viewId };
      expect(await code(read(c.support, ok))).toBe("ok");
      expect(await code(read(c.support, ok, "delivery"))).toBe("42501");
      expect(await code(read(c.support, { ...ok, viewId: null }))).toBe("42501");
      expect(await code(read(c.support, { ...ok, viewId: crypto.randomUUID() }))).toBe("42501");
      expect(await code(read(c.support, { ...ok, session: "0".repeat(64) }))).toBe("42501");
      await maintenance(c.owner, (q) => q`update support_view set opened_at = opened_at - interval '31 seconds'`);
      expect(await code(read(c.support, ok))).toBe("42501");
    });

    it("never crosses to another center, another visit or another support person", async () => {
      const id = await openVisit(c, admin, session);
      const { view_id: viewId } = await viewOpen(c.support, session, id);
      expect(await code(read(c.support, { session, id, viewId, tenantId: B.id }))).toBe("42501");

      const other = await createAdmin(c.owner, c.support);
      const s2 = await signIn(c.owner, c.support, other);
      const idB = await openVisit(c, other, s2, B);
      const viewB = (await viewOpen(c.support, s2, idB)).view_id;
      const [b] = await read(c.support, { session: s2, id: idB, viewId: viewB, tenantId: B.id });
      expect(b.subdomain).toBe("mau-b");
      expect(await code(read(c.support, { session: s2, id: idB, viewId, tenantId: B.id }))).toBe("42501"); // A's view, B's visit
      expect(await code(read(c.support, { session: s2, id, viewId }))).toBe("42501"); // the other person's visit
      expect(await viewOpen(c.support, s2, id)).toEqual({ outcome: "not_found", view_id: null });
      expect([await visitEnd(id, s2), await withdraw(id, s2)]).toEqual(["not_found", "not_found"]);
      expect((await list(s2)).map((r) => r.id)).toEqual([idB]);
      expect((await entries(c.owner, id)).some((e) => e.platform_admin_id === other.id)).toBe(false);
    });

    it("reads in READ ONLY, READ COMMITTED only; every function refuses the other isolation levels", async () => {
      const id = await openVisit(c, admin, session);
      const { view_id: viewId } = await viewOpen(c.support, session, id);
      const inMode = (mode: string, statement: string) => code(c.support.begin(mode, async (q) => {
        await setReadContext(q, { session, id, viewId });
        await q.unsafe(statement);
      }));
      expect(await inMode("read write", "select * from app_support_read_overview()")).toBe("25000");
      const uuid = `'${id}'`;
      const calls = [
        "app_support_read_overview()", "app_support_read_delivery()", "app_support_read_imports()", `app_support_view_open(${uuid}, 'overview')`,
        "app_admin_session_touch()", "app_admin_sign_out()", "app_admin_step_up_begin(decode(repeat('00', 32), 'hex'))", "app_support_center_find('mau-a')",
        `app_support_request_create('${A.id}', 'other', 'Lý do đủ dài', 30)`, "app_support_request_list()", `app_support_request_withdraw(${uuid})`,
        `app_support_visit_open(${uuid}, ${uuid}, true, 1)`, `app_support_visit_end(${uuid})`, `app_admin_setup_check('x')`,
        "app_admin_setup_complete('x', 'x', 'x', 1)", "app_admin_sign_in_begin('x', decode(repeat('00', 32), 'hex'), decode(repeat('00', 32), 'hex'))",
        `app_admin_sign_in_finish(${uuid}, true, 1, repeat('0', 64))`,
      ];
      expect(calls).toHaveLength(17); // the list of support-role.test.ts
      for (const level of ["repeatable read", "serializable"]) {
        for (const call of calls) expect(await inMode(`isolation level ${level}${call.includes("_read_") ? " read only" : ""}`, `select * from ${call}`), `${level} ${call}`).toBe("25000");
      }
    });

    it("cannot keep a read whose audit entry is rolled back: same transaction and savepoint are refused", async () => {
      const id = await openVisit(c, admin, session);
      const before = (await entries(c.owner, id)).length;
      const trick = (savepoint: boolean) => code(c.support.begin(async (q) => {
        await q`select set_config('app.admin_session_hash', ${session}, true)`;
        const openView = async (x: postgres.TransactionSql) => (await x`select view_id from app_support_view_open(${id}, 'overview')`)[0].view_id as string;
        const viewId = savepoint ? await q.savepoint(openView) : await openView(q);
        await q`set transaction read only`;
        await setReadContext(q, { session, id, viewId });
        await q`select * from app_support_read_overview()`;
      }));
      expect([await trick(false), await trick(true)]).toEqual(["42501", "42501"]);
      expect((await entries(c.owner, id)).length).toBe(before);
    });

    it("a cursor opened before the owner's End now is refused when it first runs after it", async () => {
      const id = await openVisit(c, admin, session);
      const { view_id: viewId } = await viewOpen(c.support, session, id);
      const fetchAfter = (between: () => Promise<unknown>) => code(c.support.begin("read only", async (q) => {
        await setReadContext(q, { session, id, viewId });
        await q.unsafe("declare v cursor for select * from app_support_read_overview()");
        await between();
        expect(await q.unsafe("fetch all from v")).toHaveLength(1);
      }));
      expect(await fetchAfter(async () => {})).toBe("ok");
      expect(await fetchAfter(async () => expect(await ownerEnd(c.app, id)).toBe("ok"))).toBe("42501");
    });

    it("stops when the visit ends or runs out, also in the middle of a transaction", async () => {
      const over = async (end: (id: string) => Promise<unknown>, secondsLeft?: number) => {
        const id = await openVisit(c, admin, session);
        if (secondsLeft) await age(c.owner, id, `${30 * 60 - secondsLeft} seconds`);
        const { view_id: viewId } = await viewOpen(c.support, session, id);
        const result = await c.support.begin("read only", async (q) => {
          await setReadContext(q, { session, id, viewId });
          await q`select * from app_support_read_overview()`;
          await end(id);
          await setReadContext(q, { session, id, viewId });
          return code(q.savepoint((sp) => sp`select * from app_support_read_overview()`));
        });
        return { id, result };
      };
      const ended = await over((id) => ownerEnd(c.app, id));
      expect(ended.result).toBe("42501");
      expect(await viewOpen(c.support, session, ended.id)).toMatchObject({ outcome: "refused" });
      expect((await entries(c.owner, ended.id)).slice(-2)).toMatchObject([
        { action: "support.ended", actor_type: "user", actor_user_id: ownerOf(A).id, data: { endReason: "owner_ended" } },
        { action: "support.refused", data: { view: "overview", refusal: "ended" } },
      ]);
      // The only owner ended it: nobody to tell.
      expect((await notices(c.owner, ended.id)).map((n) => n.kind)).toEqual(["support.requested", "support.opened"]);

      const expired = await over(() => new Promise((r) => setTimeout(r, 3100)), 3);
      expect(expired.result).toBe("42501");
      expect(await stateOf(expired.id)).toBe("expired");
      expect([await ownerEnd(c.app, expired.id), await visitEnd(expired.id)]).toEqual(["not_possible", "not_possible"]);
      expect((await entries(c.owner, expired.id)).map((e) => e.action)).toEqual(["support.requested", "support.approved", "support.opened", "support.viewed"]);
      expect((await notices(c.owner, expired.id)).map((n) => n.kind)).toEqual(["support.requested", "support.opened"]); // running out tells nobody
      await viewOpen(c.support, session, expired.id);
      expect((await entries(c.owner, expired.id)).at(-1)).toMatchObject({ action: "support.refused", data: { refusal: "expired" } });

      const suspended = await over(() => setTenant(A, "suspended")).finally(() => setTenant(A, "active"));
      expect(suspended.result).toBe("42501");
      await visitEnd(suspended.id); // one open visit per person
      // Past requests leave the 24-hour count of three per person and center.
      for (const id of [ended.id, expired.id, suspended.id]) await age(c.owner, id, "2 days");

      const signedOut = await over(() => asAdmin(c.support, session, (q) => q`select app_admin_sign_out()`));
      expect(signedOut.result).toBe("42501");
      session = await signIn(c.owner, c.support, admin);
      const disabled = await over(() => c.owner`select app_admin_account_disable(${admin.id})`);
      expect(disabled.result).toBe("42501");
    });

    it("a whole visit changes nothing in the center but its own rows, the audit log and the notices", async () => {
      const changes = () => maintenance(c.owner, async (q) => {
        const tables = await q<{ t: string; u: boolean }[]>`
          select c.relname as t, exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'updated_at') as u
            from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
             and c.relname not like 'platform\\_admin%' and c.relname not in ('support_access', 'support_view', 'audit_log', 'notification') order by 1`;
        const out: Record<string, string> = {};
        for (const { t, u } of tables) {
          await q.unsafe(`alter table ${t} no force row level security`);
          const [r] = await q.unsafe(`select count(*)::text as n, ${u ? "max(updated_at)::text" : "null"} as at from ${t}`);
          out[t] = `${r.n} ${r.at}`;
          if (t !== "tenant_domain") await q.unsafe(`alter table ${t} force row level security`);
        }
        return out;
      });
      const before = await changes();
      const id = await openVisit(c, admin, session);
      for (const v of ["overview", "delivery", "imports"]) await read(c.support, { session, id, viewId: (await viewOpen(c.support, session, id, v)).view_id }, v);
      await visitEnd(id);
      expect(await changes()).toEqual(before);
      expect(Object.keys(before).length).toBeGreaterThan(50);
      for (const t of ["support_access", "audit_log", "notification", "student", "platform_admin"]) {
        for (const q of [`select * from ${t}`, `delete from ${t}`]) expect(await code(c.support.unsafe(q)), q).toBe("42501");
      }
    });

    it("returns no personal data, free text, amount, file name or payment import", async () => {
      const marks = { file: "danh-sach-mau-bimat.xlsx", header: "Cột bí mật mẫu", phone: "*******919" };
      const importId = crypto.randomUUID();
      await asStaff(c.app, A, async (q) => {
        for (const kind of ["students", "payments"]) {
          await q`insert into import_job (id, tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows)
                  values (${kind === "students" ? importId : crypto.randomUUID()}, ${A.id}, ${A.branches[0].id}, ${ownerOf(A).id}, ${kind}, ${`imports/${marks.file}`}, ${marks.file}, ${[marks.header]}, 4242)`;
        }
      });
      try {
        const id = await openVisit(c, admin, session);
        const all: Record<string, unknown>[] = [];
        for (const v of ["overview", "delivery", "imports"]) all.push(...(await read(c.support, { session, id, viewId: (await viewOpen(c.support, session, id, v)).view_id }, v)));
        expect(all.filter((r) => r.total_rows === 4242)).toEqual([expect.objectContaining({ kind: "students" })]);
        expect(all.some((r) => r.kind === "payments")).toBe(false);
        const text = JSON.stringify(all) + JSON.stringify(await list());
        const secrets = await maintenance(c.owner, async (q) => {
          const out: string[] = [...Object.values(marks)];
          const columns = await q<{ t: string; c: string }[]>`
            select table_name as t, column_name as c from information_schema.columns
             where table_schema = 'public' and (table_name, column_name) in (('app_user','full_name'), ('app_user','email'), ('student','full_name'), ('student','phone'),
               ('student','school'), ('student','date_of_birth'), ('guardian','full_name'), ('guardian','phone'), ('guardian','email'), ('teacher','full_name'), ('lead','note'),
               ('branch','address'), ('import_job','file_name'), ('import_job','file_key'), ('message','rendered_text'), ('message','provider_message_id'),
               ('message','recipient_phone_masked'), ('enrolment_price','agreed_price_vnd'), ('payment','amount_vnd'), ('course','name'))`;
          expect(columns.length).toBeGreaterThan(12);
          for (const { t, c: col } of columns) {
            await q.unsafe(`alter table ${t} no force row level security`);
            const rows = await q.unsafe(`select distinct ${col}::text as v from ${t} where ${col} is not null`);
            out.push(...rows.map((r) => r.v as string).filter((v) => v.length > 3));
            await q.unsafe(`alter table ${t} force row level security`);
          }
          return out;
        });
        expect(secrets.length).toBeGreaterThan(50);
        expect(secrets.filter((s) => text.includes(s))).toEqual([]);
      } finally {
        await asStaff(c.app, A, (q) => q`delete from import_job where file_name = ${marks.file}`);
      }
    });
  });

  describe("the center's side", () => {
    it("only an active owner of the same center decides, ends and reads", async () => {
      const { id } = await request(c.support, session);
      const call = (sql: string) => (q: postgres.TransactionSql) => q.unsafe(sql);
      const seen = "select id from support_access";
      for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"]) {
        for (const f of [`app_support_access_decide('${id}', 'approved')`, `app_support_access_cancel_approval('${id}')`, `app_support_access_end('${id}')`]) {
          expect(await code(asStaff(c.app, A, call(`select ${f}`), role)), `${role} ${f}`).toBe("42501");
        }
        expect(await asStaff(c.app, A, async (q) => (await q.unsafe(seen)).length, role), role).toBe(0);
        expect(await asStaff(c.app, A, async (q) => (await q.unsafe("select 1 from audit_log where action like 'support.%'")).length, role), role).toBe(0);
      }
      // A role in the settings is not enough: the login itself must be an owner's.
      const sales = A.users.find((u) => u.role === "sales")!;
      expect(await code(asStaff(c.app, A, async (q) => {
        await q`select set_config('app.user_id', ${sales.id}, true)`;
        await q`select app_support_access_decide(${id}, 'approved')`;
      }))).toBe("42501");
      expect([await decide(c.app, id, "approved", B), await cancelApproval(c.app, id, B), await ownerEnd(c.app, id, B)]).toEqual(["not_found", "not_found", "not_found"]);
      expect(await asStaff(c.app, B, async (q) => (await q.unsafe(seen)).length)).toBe(0);
      expect(await asStaff(c.app, A, async (q) => (await q.unsafe(seen)).length)).toBe(1);
      expect(await asStaff(c.app, A, async (q) => (await q.unsafe("select 1 from audit_log where action like 'support.%'")).length)).toBe(1);
      expect(await code(asStaff(c.app, A, call("select opened_session_id from support_access")))).toBe("42501");
      expect(await code(asStaff(c.app, A, call("update support_access set minutes = 60")))).toBe("42501");
      expect(await decide(c.app, id)).toBe("ok");
    });

    it("another owner of the center may cancel or end, and is told when someone else ended it; a disabled one may not", async () => {
      const second = crypto.randomUUID();
      const asSecond = (sql: string) => asStaff(c.app, A, async (q) => {
        await q`select set_config('app.user_id', ${second}, true)`;
        return (await q.unsafe(sql))[0].r;
      });
      await asStaff(c.app, A, (q) => q`insert into app_user (id, tenant_id, email, full_name, role, status) values (${second}, ${A.id}, 'owner2.support@example.com', 'Chủ thứ hai (mẫu)', 'owner', 'active')`);
      let decided: string | undefined;
      try {
        const first = (await request(c.support, session)).id;
        await decide(c.app, first);
        expect(await asSecond(`select app_support_access_cancel_approval('${first}') as r`)).toBe("ok");
        decided = await openVisit(c, admin, session);
        expect(await ownerEnd(c.app, decided)).toBe("ok");
        const told = await notices(c.owner, decided);
        expect(told.filter((n) => n.kind === "support.ended").map((n) => n.recipient_user_id)).toEqual([second]);
        expect(told.filter((n) => n.kind === "support.opened")).toHaveLength(2);
        await asStaff(c.app, A, (q) => q`update app_user set status = 'disabled' where id = ${second}`);
        const { id } = await request(c.support, session);
        expect(await code(asSecond(`select app_support_access_decide('${id}', 'approved') as r`))).toBe("42501");
      } finally {
        await cleanUp(c.owner);
        await asStaff(c.app, A, (q) => q`delete from app_user where id = ${second}`);
      }
    });

    it("the web app's login cannot write a support notice or entry by hand", async () => {
      const id = crypto.randomUUID();
      expect(await code(asStaff(c.app, A, (q) => q`insert into notification (tenant_id, recipient_user_id, kind, entity_type, entity_id) values (${A.id}, ${ownerOf(A).id}, 'support.opened', 'support_access', ${id})`))).toBe("42501");
      expect(await code(asStaff(c.app, A, (q) => q`insert into audit_log (tenant_id, actor_type, platform_admin_id, action, entity_type, entity_id) values (${A.id}, 'platform', ${admin.id}, 'support.opened', 'support_access', ${id})`))).toBe("42501");
      expect(await code(asStaff(c.app, A, (q) => q`insert into audit_log (tenant_id, actor_type, actor_user_id, platform_admin_id, action, entity_type, entity_id) values (${A.id}, 'user', ${ownerOf(A).id}, ${admin.id}, 'permission.denied', 'support_access', ${id})`))).toBe("23514");
    });

    it("no actor of the web app's login can forge a support entry; its other entries still work", async () => {
      const id = crypto.randomUUID();
      const forge = (actor: "user" | "system" | "anonymous", action: string) => code(asStaff(c.app, A, async (q) => {
        if (actor !== "user") await q`select set_config('app.actor_type', ${actor}, true), set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`;
        await q`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
                values (${A.id}, ${actor}, ${actor === "user" ? ownerOf(A).id : null}, ${action}, 'support_access', ${id})`;
        if (!action.startsWith("support.")) throw new Error("allowed, rolled back");
      }));
      for (const actor of ["user", "system", "anonymous"] as const) {
        for (const action of ["support.approved", "support.ended", "support.viewed"]) expect(await forge(actor, action), `${actor} ${action}`).toBe("42501");
        expect(await forge(actor, "permission.denied"), actor).toBe("allowed, rolled back");
      }
      expect(await entries(c.owner, id)).toEqual([]);
    });
  });

  describe("rollback of 0194", () => {
    it("refuses while a support entry exists", async () => {
      await request(c.support, session);
      await expect(c.owner.begin((q) => q.unsafe(ROLLBACK_0194))).rejects.toThrow(/platform support entries/);
    });

    it("restores 0192's state; re-applying it, and the chain through 0191, end where they started", async () => {
      await cleanUp(c.owner);
      const rolledBack: Record<string, unknown> = {};
      class Rollback extends Error {}
      await c.owner.begin(async (q) => {
        const state = async () => ({
          tables: (await q`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1`).map((r) => r.relname),
          functions: (await q`select p.oid::regprocedure::text as f, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl from pg_proc p
                              where pronamespace = 'public'::regnamespace and prokind = 'f' order by 1`).map((r) => ({ ...r })),
          policies: (await q`select tablename, policyname, permissive, roles::text, cmd, qual, with_check from pg_policies order by 1, 2`).map((r) => ({ ...r })),
          checks: (await q`select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as d from pg_constraint where contype in ('c', 'f') and connamespace = 'public'::regnamespace order by 1, 2`).map((r) => ({ ...r })),
        });
        rolledBack.before = await state();
        await q.unsafe(ROLLBACK_0194);
        rolledBack.down = await state();
        await q.unsafe(REAPPLY_0194);
        rolledBack.again = await state();
        await q.unsafe(ROLLBACK_0191);
        await q.unsafe(REAPPLY_0191);
        rolledBack.chain = await state();
        throw new Rollback();
      }).catch((e: unknown) => {
        if (!(e instanceof Rollback)) throw e;
      });
      const down = rolledBack.down as { tables: string[]; functions: { f: string }[] };
      expect(down.tables.filter((t) => /^(platform_admin|support_)/.test(t))).toEqual([]);
      expect(down.functions.filter(({ f }) => /^(app_admin_|app_support_|support_)/.test(f))).toEqual([]);
      expect(rolledBack.again).toEqual(rolledBack.before);
      expect(rolledBack.chain).toEqual(rolledBack.before);
      expect(ROLLBACK_0191.startsWith(ROLLBACK_0194)).toBe(true);
      expect(ROLLBACK_0194.endsWith(DOWN_0194)).toBe(true);
    });
  });
});
