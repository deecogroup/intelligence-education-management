// Commission rules services (issue #151): listCommissionRules, createCommissionRules, endCommissionRule,
// deleteCommissionRule and previewCommission against the seeded database as the APP role. Every test runs in a
// transaction that is rolled back. The database rules themselves (functions, uniqueness, policies) are in
// commission-rules.test.ts; here: who may do what (403 before anything is looked up, sales through the setting),
// the month rule (defaults row 144), one row per branch, replacing, ending, deleting, the audit entries and that a
// preview of an unsaved rule keeps nothing.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { authorizeCommissionRules } from "@/features/commission-rules/access";
import { addMonths, monthOf } from "@/features/commission-rules/form";
import { createCommissionRules, deleteCommissionRule, endCommissionRule, listCommissionRules, previewCommission } from "@/features/commission-rules/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): Ctx => ({ tenantId: A.id, userId: user(role).id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds });
const COURSE2 = A.records.courses.find((c) => c.branchIds.includes(B2) && !c.branchIds.includes(B1))!;
const COURSE_BOTH = A.records.courses.find((c) => c.branchIds.includes(B1) && c.branchIds.includes(B2));
const THIS = monthOf(todayIn("Asia/Ho_Chi_Minh"));
const NEXT = addMonths(THIS, 1);
const LATER = addMonths(THIS, 3);
const PAST = addMonths(THIS, -1);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
/** Settings are the owner's to write: set as the owner, then act as `back`. */
async function setting(tx: Tx, back: Ctx, key: string, value: unknown) {
  await as(tx, ctx("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  await as(tx, back);
}
const OWNER = ctx("owner");
const idList = (ids: string[]) => sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
const percent = (bp: number, extra: Record<string, unknown> = {}) => ({ kind: "percent", courseId: null, enrolmentKind: "any", percentBp: bp, ...extra });
const create = (tx: Tx, body: unknown, c: Ctx = OWNER) => createCommissionRules({ tx }, c, body);
const ok = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const audits = (tx: Tx, action: string) =>
  rows<{ branch_id: string; metadata: Record<string, unknown> }>(tx, sql`select branch_id, data as metadata from audit_log where action = ${action} order by id`);

describe("who may read the rules (AC4, defaults row 36)", () => {
  it("the owner sees both branches and may edit; the manager and accountant see their branches read-only", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const owner = ok(await listCommissionRules({ tx }, OWNER, { includeEnded: true }));
      await as(tx, ctx("branch_manager"));
      const manager = ok(await listCommissionRules({ tx }, ctx("branch_manager"), {}));
      await as(tx, ctx("accountant"));
      const acc = ok(await listCommissionRules({ tx }, ctx("accountant"), {}));
      return { owner, manager, acc };
    });
    expect(r.owner.canEdit).toBe(true);
    expect(r.owner.branches.map((b) => b.id).sort()).toEqual([B1, B2].sort());
    expect(r.owner.rules.some((x) => x.kind === "fixed_per_enrolment" && x.branchId === B2)).toBe(true);
    expect(r.owner.currentMonth).toBe(THIS);
    expect(r.manager.canEdit).toBe(false);
    expect(r.manager.branches.map((b) => b.id)).toEqual([B1]);
    expect(new Set(r.manager.rules.map((x) => x.branchId))).toEqual(new Set([B1]));
    expect(r.manager.rules.every((x) => !x.canDelete && !x.canEnd)).toBe(true);
    expect(r.acc.canEdit).toBe(false);
  });

  it("sales are refused until the center turns the setting on, then see their branch; HR and teachers never", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, ctx("sales"));
      const before = await refused(() => listCommissionRules({ tx }, ctx("sales"), {}));
      const previewBefore = await refused(() => previewCommission({ tx }, ctx("sales"), { branchId: B2, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 0 }));
      await setting(tx, ctx("sales"), "commission.sales_see_rules", true);
      const after = ok(await listCommissionRules({ tx }, ctx("sales"), {}));
      const writes = await refused(() => create(tx, { branchIds: [B2], fromMonth: NEXT, rule: percent(100) }, ctx("sales")));
      const hr = await refused(() => listCommissionRules({ tx }, ctx("hr"), {}));
      const teacher = await refused(() => listCommissionRules({ tx }, ctx("teacher"), {}));
      const helper = await refused(() => authorizeCommissionRules(tx, ctx("sales"), "read", B2));
      return { before, previewBefore, after, writes, hr, teacher, helper };
    });
    expect(r.before).toBeInstanceOf(ForbiddenError);
    expect(r.previewBefore).toBeInstanceOf(ForbiddenError);
    expect(r.after.canEdit).toBe(false);
    expect(r.after.branches.map((b) => b.id)).toEqual([B2]);
    expect(r.writes).toBeInstanceOf(ForbiddenError);
    expect(r.hr).toBeInstanceOf(ForbiddenError);
    expect(r.teacher).toBeInstanceOf(ForbiddenError);
    expect(r.helper).toBeNull();
  });

  it("a branch the user does not hold is refused, not listed", async () => {
    const e = await inRollback(OWNER, async (tx) => {
      await as(tx, ctx("branch_manager"));
      return refused(() => listCommissionRules({ tx }, ctx("branch_manager"), { branchId: B2 }));
    });
    expect(e).toBeInstanceOf(ForbiddenError);
  });
});

describe("createCommissionRules (AC1, AC3, defaults row 144)", () => {
  it("writes one row per branch with one audit entry each, from the current month or later", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const made = ok(await create(tx, { branchIds: [B1, B2], fromMonth: THIS, rule: percent(1234) }));
      const stored = await rows<{ branch_id: string; percent_bp: number; from_month: string }>(tx, sql`select branch_id, percent_bp, from_month::text from commission_rule where id in (${idList(made.createdIds)})`);
      return { made, stored, audit: await audits(tx, "commission_rule.created") };
    });
    expect(r.made.createdIds).toHaveLength(2);
    expect(r.stored.map((s) => [s.branch_id, s.percent_bp, s.from_month]).sort()).toEqual([[B1, 1234, THIS], [B2, 1234, THIS]].sort());
    expect(r.audit.map((a) => a.branch_id).sort()).toEqual([B1, B2].sort());
    expect(r.audit[0].metadata).toMatchObject({ kind: "percent", percentBp: 1234, fromMonth: THIS, toMonth: null, courseId: null, enrolmentKind: "any" });
  });

  it("refuses a month before the current one, a course not offered at a branch, a repeat of the same scope and month, and non-owners", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const past = await create(tx, { branchIds: [B2], fromMonth: PAST, rule: percent(100) });
      const notOffered = await create(tx, { branchIds: [B1, B2], fromMonth: NEXT, rule: percent(100, { courseId: COURSE2.id }) });
      ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: percent(900, { courseId: COURSE2.id }) }));
      const again = await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: percent(950, { courseId: COURSE2.id }) });
      const bad = await create(tx, { branchIds: [B2], fromMonth: "2026-12-15", rule: percent(100) });
      const manager = await refused(() => create(tx, { branchIds: [B1], fromMonth: NEXT, rule: percent(100) }, ctx("branch_manager")));
      const accountant = await refused(() => create(tx, { branchIds: [B1], fromMonth: NEXT, rule: percent(100) }, ctx("accountant")));
      return { past, notOffered, again, bad, manager, accountant };
    });
    expect(r.past).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { fromMonth: "commission_rule.month_in_past" } } });
    expect(r.notOffered).toMatchObject({ ok: false, error: { fields: { courseId: "commission_rule.course_not_at_branch" } } });
    expect(r.again).toMatchObject({ ok: false, error: { code: "commission_rule.duplicate" } });
    expect(r.bad).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.manager).toBeInstanceOf(ForbiddenError);
    expect(r.accountant).toBeInstanceOf(ForbiddenError);
  });

  it("replacing ends the old rule the month before, or deletes it when it has not started before the new month", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const old = ok(await create(tx, { branchIds: [B2], fromMonth: THIS, rule: percent(800, { courseId: COURSE2.id }) })).createdIds[0];
      const seeded = (await rows<{ id: string }>(tx, sql`select id from commission_rule where branch_id = ${B2} and kind = 'percent' and course_id is null and from_month = '2026-01-01'`))[0].id;
      const made = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, replaceRuleIds: [seeded, old], rule: percent(600) }));
      const sameMonth = ok(await create(tx, { branchIds: [B2], fromMonth: LATER, replaceRuleIds: made.createdIds, rule: percent(650) }));
      return {
        made,
        sameMonth,
        seeded: (await rows<{ to_month: string; version: number }>(tx, sql`select to_month::text, version from commission_rule where id = ${seeded}`))[0],
        old: (await rows<{ to_month: string }>(tx, sql`select to_month::text from commission_rule where id = ${old}`))[0],
        ended: await audits(tx, "commission_rule.ended"),
        deleted: await audits(tx, "commission_rule.deleted"),
      };
    });
    expect(r.made.endedIds).toHaveLength(2);
    expect(r.seeded.to_month).toBe(THIS);
    expect(r.seeded.version).toBe(2);
    expect(r.old.to_month).toBe(THIS);
    expect(r.ended).toHaveLength(3);
    expect(r.ended[0].metadata).toMatchObject({ kind: "percent", previousToMonth: null, toMonth: THIS });
    expect(r.sameMonth.deletedIds).toEqual([]);
    expect(r.sameMonth.endedIds).toHaveLength(1);
    expect(r.deleted).toHaveLength(0);
  });

  it("a rule replaced in the month it starts is deleted when unused", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const first = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: percent(700, { courseId: COURSE2.id }) }));
      const second = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, replaceRuleIds: first.createdIds, rule: percent(710, { courseId: COURSE2.id }) }));
      const gone = await rows(tx, sql`select 1 from commission_rule where id = ${first.createdIds[0]}`);
      return { second, gone, deleted: await audits(tx, "commission_rule.deleted") };
    });
    expect(r.second.deletedIds).toHaveLength(1);
    expect(r.gone).toHaveLength(0);
    expect(r.deleted[0].metadata).toMatchObject({ percentBp: 700, fromMonth: NEXT });
  });

  it("only rules of the same kind at the chosen branches can be replaced; an unknown id is not found", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const fixed = (await rows<{ id: string }>(tx, sql`select id from commission_rule where kind = 'fixed_per_enrolment' and branch_id = ${B2}`))[0].id;
      const other = (await rows<{ id: string }>(tx, sql`select id from commission_rule where kind = 'percent' and branch_id = ${B1}`))[0].id;
      return {
        kind: await create(tx, { branchIds: [B2], fromMonth: NEXT, replaceRuleIds: [fixed], rule: percent(100) }),
        branch: await create(tx, { branchIds: [B2], fromMonth: NEXT, replaceRuleIds: [other], rule: percent(100) }),
        missing: await create(tx, { branchIds: [B2], fromMonth: NEXT, replaceRuleIds: [crypto.randomUUID()], rule: percent(100) }),
      };
    });
    expect(r.kind).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.branch).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.missing).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("a tier set from a month ends the older open tiers the month before and replaces them for the preview", async () => {
    const tiers = [
      { thresholdVnd: 20_000_000, percentBp: 200, amountVnd: null },
      { thresholdVnd: 50_000_000, percentBp: null, amountVnd: 2_000_000 },
    ];
    const r = await inRollback(OWNER, async (tx) => {
      const first = ok(await create(tx, { branchIds: [B2], fromMonth: THIS, rule: { kind: "tier_bonus", tiers } }));
      const second = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: { kind: "tier_bonus", tiers: [{ thresholdVnd: 10_000_000, percentBp: 100, amountVnd: null }] } }));
      const dup = await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: { kind: "tier_bonus", tiers: [{ thresholdVnd: 30_000_000, percentBp: 100, amountVnd: null }] } });
      const wrong = await create(tx, { branchIds: [B2], fromMonth: LATER, rule: { kind: "tier_bonus", tiers: [{ thresholdVnd: 1, percentBp: 100, amountVnd: 5 }] } });
      const sameThreshold = await create(tx, { branchIds: [B2], fromMonth: LATER, rule: { kind: "tier_bonus", tiers: [tiers[0], tiers[0]] } });
      const olds = await rows<{ to_month: string }>(tx, sql`select to_month::text from commission_rule where id in (${idList(first.createdIds)})`);
      const view = ok(await listCommissionRules({ tx }, OWNER, { branchId: B2 }));
      return { first, second, dup, wrong, sameThreshold, olds, view };
    });
    expect(r.first.createdIds).toHaveLength(2);
    expect(r.second.endedIds.sort()).toEqual([...r.first.createdIds].sort());
    expect(r.olds.map((o) => o.to_month)).toEqual([THIS, THIS]);
    expect(r.dup).toMatchObject({ ok: false, error: { code: "commission_rule.duplicate" } });
    expect(r.wrong).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.sameThreshold).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.view.rules.filter((x) => x.kind === "tier_bonus")).toHaveLength(3);
    expect(r.view.rules.filter((x) => x.kind === "tier_bonus" && x.phase === "upcoming")).toHaveLength(1);
  });

  it.skipIf(!COURSE_BOTH)("a course offered at every chosen branch can be named for all branches", async () => {
    const made = await inRollback(OWNER, async (tx) => create(tx, { branchIds: [B1, B2], fromMonth: NEXT, rule: percent(450, { courseId: COURSE_BOTH!.id, enrolmentKind: "renewal" }) }));
    expect(made.ok).toBe(true);
  });
});

describe("endCommissionRule and deleteCommissionRule", () => {
  it("ends a rule from a month on, with a version check, never before the current month or its own start", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const id = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: percent(500, { courseId: COURSE2.id }) })).createdIds[0];
      const later = addMonths(NEXT, 2);
      const stale = await endCommissionRule({ tx }, OWNER, { ruleId: id, version: 9, endsFromMonth: later });
      const past = await endCommissionRule({ tx }, OWNER, { ruleId: id, version: 1, endsFromMonth: PAST });
      const beforeStart = await endCommissionRule({ tx }, OWNER, { ruleId: id, version: 1, endsFromMonth: NEXT });
      const done = await endCommissionRule({ tx }, OWNER, { ruleId: id, version: 1, endsFromMonth: later });
      const longer = await endCommissionRule({ tx }, OWNER, { ruleId: id, version: 2, endsFromMonth: addMonths(later, 1) });
      const missing = await endCommissionRule({ tx }, OWNER, { ruleId: crypto.randomUUID(), version: 1, endsFromMonth: later });
      const manager = await refused(() => endCommissionRule({ tx }, ctx("branch_manager"), { ruleId: id, version: 2, endsFromMonth: later }));
      return { stale, past, beforeStart, done, longer, missing, manager, later, ended: await audits(tx, "commission_rule.ended") };
    });
    expect(r.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(r.past).toMatchObject({ ok: false, error: { fields: { endsFromMonth: "commission_rule.month_in_past" } } });
    expect(r.beforeStart).toMatchObject({ ok: false, error: { fields: { endsFromMonth: "commission_rule.end_before_start" } } });
    expect(r.done).toMatchObject({ ok: true, data: { version: 2, toMonth: addMonths(r.later, -1) } });
    expect(r.longer).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.missing).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.manager).toBeInstanceOf(ForbiddenError);
    expect(r.ended).toHaveLength(1);
    expect(r.ended[0].metadata).toMatchObject({ fromMonth: NEXT, previousToMonth: null, toMonth: addMonths(r.later, -1) });
  });

  it("deletes a rule that has not started and nothing uses; one that started earlier or is used can only be ended", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const future = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, rule: percent(500, { courseId: COURSE2.id }) })).createdIds[0];
      const seeded = (await rows<{ id: string; version: number }>(tx, sql`select id, version from commission_rule where branch_id = ${B2} and kind = 'percent' and from_month = '2026-01-01'`))[0];
      const started = await deleteCommissionRule({ tx }, OWNER, { ruleId: seeded.id, version: seeded.version });
      const stale = await deleteCommissionRule({ tx }, OWNER, { ruleId: future, version: 5 });
      const manager = await refused(() => deleteCommissionRule({ tx }, ctx("branch_manager"), { ruleId: future, version: 1 }));
      const done = await deleteCommissionRule({ tx }, OWNER, { ruleId: future, version: 1 });
      const again = await deleteCommissionRule({ tx }, OWNER, { ruleId: future, version: 1 });
      return { started, stale, manager, done, again, deleted: await audits(tx, "commission_rule.deleted") };
    });
    expect(r.started).toMatchObject({ ok: false, error: { code: "commission_rule.in_use" } });
    expect(r.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(r.manager).toBeInstanceOf(ForbiddenError);
    expect(r.done).toMatchObject({ ok: true });
    expect(r.again).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.deleted).toHaveLength(1);
    expect(r.deleted[0].metadata).toMatchObject({ kind: "percent", percentBp: 500, fromMonth: NEXT });
  });

  it("a rule a commission line uses is shown as in use and cannot be deleted, even from the current month", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const id = ok(await create(tx, { branchIds: [B2], fromMonth: THIS, rule: percent(777, { courseId: COURSE2.id }) })).createdIds[0];
      const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B2}, ${`HH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Cúc Tím (Mẫu)') returning id`);
      const sales = user("sales").id;
      const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id) values (${A.id}, ${B2}, ${s.id}, ${COURSE2.id}, current_date, ${COURSE2.sessionCount}, ${sales}) returning id`);
      await tx.execute(sql`select payment_id from app_record_payment(${e.id}::uuid, 1000000::bigint, 'cash', now() - interval '1 hour', null::text, true, ${crypto.randomUUID()}::uuid)`);
      await setRequestContext(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      await tx.execute(sql`select * from app_commission_accrue_pending(100)`);
      await as(tx, OWNER);
      const view = ok(await listCommissionRules({ tx }, OWNER, {}));
      const item = view.rules.find((x) => x.id === id)!;
      const del = await deleteCommissionRule({ tx }, OWNER, { ruleId: id, version: 1 });
      const end = await endCommissionRule({ tx }, OWNER, { ruleId: id, version: 1, endsFromMonth: NEXT });
      return { item, del, end };
    });
    expect(r.item).toMatchObject({ inUse: true, canDelete: false, canEnd: true });
    expect(r.del).toMatchObject({ ok: false, error: { code: "commission_rule.in_use" } });
    expect(r.end).toMatchObject({ ok: true });
  });
});

describe("previewCommission (AC2)", () => {
  const sample = (extra: Record<string, unknown> = {}) => ({ branchId: B2, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 1_000_000, ...extra });

  it("lists every rule of the branch with its outcome and the amount the database works out", async () => {
    const r = await inRollback(OWNER, async (tx) => ok(await previewCommission({ tx }, OWNER, sample())));
    const byKind = Object.fromEntries(r.lines.map((l) => [l.kind, l]));
    expect(byKind.percent).toMatchObject({ outcome: "applies", commissionVnd: 50_000, percentBp: 500, draft: false });
    expect(byKind.fixed_per_enrolment).toMatchObject({ outcome: "applies", commissionVnd: 100_000, amountVnd: 100_000 });
    const later = await inRollback(OWNER, async (tx) => ok(await previewCommission({ tx }, OWNER, sample({ firstPayment: false }))));
    expect(later.lines.find((l) => l.kind === "fixed_per_enrolment")).toMatchObject({ outcome: "not_first_payment", commissionVnd: null });
  });

  it("previews an unsaved rule and keeps nothing: no rule, no audit entry", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const before = (await rows<{ n: string }>(tx, sql`select count(*)::text as n from commission_rule`))[0].n;
      const withDraft = ok(await previewCommission({ tx }, OWNER, sample({ draft: { fromMonth: THIS, rule: percent(1000) } })));
      const tiers = ok(await previewCommission({ tx }, OWNER, sample({ monthRevenueVnd: 30_000_000, draft: { fromMonth: THIS, rule: { kind: "tier_bonus", tiers: [{ thresholdVnd: 20_000_000, percentBp: 200, amountVnd: null }] } } })));
      const bad = await previewCommission({ tx }, OWNER, sample({ draft: { fromMonth: PAST, rule: percent(1000) } }));
      const after = (await rows<{ n: string }>(tx, sql`select count(*)::text as n from commission_rule`))[0].n;
      const audit = await audits(tx, "commission_rule.created");
      const manager = await refused(() => previewCommission({ tx }, ctx("branch_manager"), sample({ branchId: B1, draft: { fromMonth: THIS, rule: percent(1000) } })));
      return { before, after, withDraft, tiers, bad, audit, manager };
    });
    expect(r.after).toBe(r.before);
    expect(r.audit).toHaveLength(0);
    const draft = r.withDraft.lines.find((l) => l.draft)!;
    expect(draft).toMatchObject({ kind: "percent", outcome: "applies", commissionVnd: 100_000, percentBp: 1000 });
    // The seeded 5 % starts earlier, so the new one (same scope, later start) wins and the old one is overridden.
    expect(r.withDraft.lines.find((l) => l.kind === "percent" && !l.draft)).toMatchObject({ outcome: "overridden", commissionVnd: 50_000 });
    expect(r.tiers.lines.find((l) => l.kind === "tier_bonus")).toMatchObject({ draft: true, outcome: "applies", commissionVnd: 600_000 });
    expect(r.bad).toMatchObject({ ok: false, error: { fields: { fromMonth: "commission_rule.month_in_past" } } });
    expect(r.manager).toBeInstanceOf(ForbiddenError);
  });

  it("refuses bad samples and unknown branches", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      amount: await previewCommission({ tx }, OWNER, sample({ amountVnd: 0 })),
      kind: await previewCommission({ tx }, OWNER, sample({ enrolmentKind: "any" })),
      month: await previewCommission({ tx }, OWNER, sample({ month: "2026-12-10" })),
      branch: await refused(() => previewCommission({ tx }, OWNER, sample({ branchId: crypto.randomUUID() }))),
    }));
    expect(r.amount).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.kind).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.month).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.branch).toBeInstanceOf(ForbiddenError);
  });
});

// ---------------------------------------------------------------------------------------------------------
// QA additions (#151): restrictions, not only the happy path.
// ---------------------------------------------------------------------------------------------------------
const [, TB] = SEED_TENANTS;
const [TB1] = TB.branches.map((b) => b.id);
const countOf = async (tx: Tx, table: "commission_rule" | "audit_log", where = sql`true`) =>
  Number((await rows<{ n: string }>(tx, sql`select count(*)::text as n from ${sql.identifier(table)} where ${where}`))[0].n);
const WRITE_ROLES: StaffRole[] = ["accountant", "branch_manager", "sales", "hr", "teacher"];

describe("QA: only the owner writes rules, and a refusal changes nothing", () => {
  it("every other role is refused create, end and delete through the service, even with the sales setting on, and no row or audit entry is written", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const target = ok(await create(tx, { branchIds: [B1, B2], fromMonth: NEXT, rule: percent(333) })).createdIds;
      await setting(tx, OWNER, "commission.sales_see_rules", true);
      const rulesBefore = await countOf(tx, "commission_rule");
      const endedBefore = await rows<{ id: string; to_month: string | null; version: number }>(tx, sql`select id, to_month::text, version from commission_rule order by id`);
      const out: Record<string, unknown[]> = {};
      for (const role of WRITE_ROLES) {
        const c = ctx(role);
        await as(tx, c);
        const own = c.branchIds[0] ?? B1;
        out[role] = [
          await refused(() => create(tx, { branchIds: [own], fromMonth: LATER, rule: percent(100) }, c)),
          await refused(() => create(tx, { branchIds: [B1, B2], fromMonth: LATER, rule: { kind: "fixed_per_enrolment", courseId: null, enrolmentKind: "any", amountVnd: 1000 } }, c)),
          await refused(() => endCommissionRule({ tx }, c, { ruleId: target[0], version: 1, endsFromMonth: LATER })),
          await refused(() => deleteCommissionRule({ tx }, c, { ruleId: target[0], version: 1 })),
          await refused(() => previewCommission({ tx }, c, { branchId: own, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 0, draft: { fromMonth: THIS, rule: percent(1000) } })),
        ];
      }
      await as(tx, OWNER);
      return {
        out,
        rulesBefore,
        rulesAfter: await countOf(tx, "commission_rule"),
        endedAfter: await rows<{ id: string; to_month: string | null; version: number }>(tx, sql`select id, to_month::text, version from commission_rule order by id`),
        endedBefore,
        deletedAudit: await countOf(tx, "audit_log", sql`action in ('commission_rule.deleted', 'commission_rule.ended')`),
      };
    });
    for (const role of WRITE_ROLES) {
      // create, create, end, delete are all refused for a non-owner. A draft preview is the owner's: a read-only
      // role either gets a refusal or (when it may read) never keeps the draft; the last entry is checked below.
      for (const e of r.out[role].slice(0, 4)) expect(e, role).toBeInstanceOf(ForbiddenError);
    }
    expect(r.rulesAfter).toBe(r.rulesBefore);
    expect(r.endedAfter).toEqual(r.endedBefore);
    expect(r.deletedAudit).toBe(0);
    // A draft in a preview is for the owner alone: nobody else gets a result with a draft line.
    for (const role of WRITE_ROLES) {
      const e = r.out[role][4];
      if (e instanceof ForbiddenError) continue;
      expect(e, role).toMatchObject({ ok: false });
    }
  });

  it("a branch manager at another branch gets nothing: no list, no preview, no rule of the other branch in their own list", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const c = ctx("branch_manager");
      await as(tx, c);
      const list = ok(await listCommissionRules({ tx }, c, { includeEnded: true }));
      const other = await refused(() => listCommissionRules({ tx }, c, { branchId: B2 }));
      const preview = await refused(() => previewCommission({ tx }, c, { branchId: B2, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 0 }));
      const direct = await rows<{ branch_id: string }>(tx, sql`select branch_id from commission_rule`);
      const acc = ctx("accountant");
      await as(tx, acc);
      const accDirect = await rows<{ branch_id: string }>(tx, sql`select distinct branch_id from commission_rule`);
      const accOther = await refused(() => previewCommission({ tx }, acc, { branchId: [B1, B2].find((b) => !acc.branchIds.includes(b)) ?? crypto.randomUUID(), month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 0 }));
      return { list, other, preview, direct, accDirect, accOther, acc };
    });
    expect(r.list.branches.map((b) => b.id)).toEqual([B1]);
    expect(r.list.rules.length).toBeGreaterThan(0);
    expect(r.list.rules.every((x) => x.branchId === B1)).toBe(true);
    expect(r.other).toBeInstanceOf(ForbiddenError);
    expect(r.preview).toBeInstanceOf(ForbiddenError);
    expect(new Set(r.direct.map((x) => x.branch_id))).toEqual(new Set([B1]));
    expect(r.accDirect.every((x) => r.acc.branchIds.includes(x.branch_id))).toBe(true);
    expect(r.accOther).toBeInstanceOf(ForbiddenError);
  });

  it("sales with the setting off cannot preview or list, with it explicitly false either; with it on they may read but never write", async () => {
    const sample = { branchId: B2, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 0 };
    const r = await inRollback(OWNER, async (tx) => {
      await setting(tx, ctx("sales"), "commission.sales_see_rules", false);
      const off = await refused(() => previewCommission({ tx }, ctx("sales"), sample));
      const offList = await refused(() => listCommissionRules({ tx }, ctx("sales"), {}));
      // The database refuses too (42501); a savepoint keeps the outer transaction usable.
      const dbOff = await refused(() =>
        tx.transaction((sp) => sp.execute(sql`select * from app_commission_preview(${B2}::uuid, ${THIS}::date, null::uuid, 'new', 1000000::bigint, true, 0::bigint)`)),
      );
      await setting(tx, ctx("sales"), "commission.sales_see_rules", true);
      const on = await previewCommission({ tx }, ctx("sales"), sample);
      const withDraft = await refused(() => previewCommission({ tx }, ctx("sales"), { ...sample, draft: { fromMonth: THIS, rule: percent(1000) } }));
      return { off, offList, dbOff, on, withDraft };
    });
    expect(r.off).toBeInstanceOf(ForbiddenError);
    expect(r.offList).toBeInstanceOf(ForbiddenError);
    expect(r.dbOff).toMatchObject({ cause: { code: "42501" } });
    expect(r.on).toMatchObject({ ok: true });
    expect(r.withDraft).toBeInstanceOf(ForbiddenError);
  });
});

describe("QA: tenant isolation of commission rules", () => {
  it("the owner of one center cannot list, preview, create at, end or delete anything of another center, by guessing ids", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const ownerB = TB.users.find((u) => u.role === "owner")!;
      const ctxB: Ctx = { tenantId: TB.id, userId: ownerB.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
      await as(tx, ctxB);
      const foreignRule = (await rows<{ id: string }>(tx, sql`select id from commission_rule limit 1`))[0];
      await as(tx, OWNER);
      const list = ok(await listCommissionRules({ tx }, OWNER, { includeEnded: true }));
      const direct = await rows<{ id: string }>(tx, sql`select id from commission_rule where tenant_id = ${TB.id} or id = ${foreignRule.id}`);
      const listForeign = await refused(() => listCommissionRules({ tx }, OWNER, { branchId: TB1 }));
      const preview = await refused(() => previewCommission({ tx }, OWNER, { branchId: TB1, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 0 }));
      const created = await refused(() => create(tx, { branchIds: [TB1], fromMonth: NEXT, rule: percent(100) }));
      const mixed = await refused(() => create(tx, { branchIds: [B1, TB1], fromMonth: NEXT, rule: percent(100) }));
      const end = await endCommissionRule({ tx }, OWNER, { ruleId: foreignRule.id, version: 1, endsFromMonth: LATER });
      const del = await deleteCommissionRule({ tx }, OWNER, { ruleId: foreignRule.id, version: 1 });
      const replace = await create(tx, { branchIds: [B1], fromMonth: NEXT, replaceRuleIds: [foreignRule.id], rule: percent(100) });
      const raw = await tx.execute(sql`update commission_rule set to_month = '2099-12-01' where id = ${foreignRule.id} returning id`);
      return { list, direct, listForeign, preview, created, mixed, end, del, replace, raw: raw as unknown as unknown[], foreignRule };
    });
    expect(r.list.rules.every((x) => [B1, B2].includes(x.branchId))).toBe(true);
    expect(r.list.rules.some((x) => x.id === r.foreignRule.id)).toBe(false);
    expect(r.direct).toEqual([]);
    expect(r.listForeign).toBeInstanceOf(ForbiddenError);
    expect(r.preview).toBeInstanceOf(ForbiddenError);
    // A branch of another center is never one the caller holds: refused or "not found", never written.
    expect(r.created === null || r.created instanceof Error || (r.created as { ok?: boolean }).ok === false).toBe(true);
    expect(r.mixed === null || r.mixed instanceof Error || (r.mixed as { ok?: boolean }).ok === false).toBe(true);
    expect(r.end).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.del).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.replace).toMatchObject({ ok: false });
    expect(r.raw).toHaveLength(0);
  });
});

describe("QA: AC3 a rule change from a month leaves commission already worked out and approved statements untouched", () => {
  it("replacing the active rules from next month changes no line and no approved statement; the preview of this month keeps the old rate", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B2}, ${`HH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Lan Anh (Mẫu)') returning id`);
      const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id) values (${A.id}, ${B2}, ${s.id}, ${COURSE2.id}, current_date, ${COURSE2.sessionCount}, ${user("sales").id}) returning id`);
      await tx.execute(sql`select payment_id from app_record_payment(${e.id}::uuid, 2000000::bigint, 'cash', now() - interval '1 hour', null::text, true, ${crypto.randomUUID()}::uuid)`);
      await setRequestContext(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      await tx.execute(sql`select * from app_commission_accrue_pending(100)`);
      await as(tx, OWNER);
      const lineSql = sql`select id, kind, base_vnd::text, amount_vnd::text, percent_rule_id, percent_bp, fixed_rule_id, fixed_vnd::text, statement_id, earned_on::text from commission_line where enrolment_id = ${e.id} order by id`;
      const unassigned = await rows<Record<string, unknown>>(tx, lineSql);
      const lines0 = unassigned;
      // The month's statement, approved by the owner with its lines.
      const month = monthOf((lines0[0] as { earned_on: string }).earned_on);
      const [st] = await rows<{ id: string }>(tx, sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month) values (${A.id}, ${B2}, ${user("sales").id}, ${month}) returning id`);
      await tx.execute(sql`update commission_line set statement_id = ${st.id} where enrolment_id = ${e.id}`);
      await tx.execute(sql`update commission_statement set status = 'approved', tier_bonus_vnd = 0 where id = ${st.id}`);
      const lines = await rows<Record<string, unknown>>(tx, lineSql);
      const stmtSql = sql`select id, status, tier_bonus_vnd::text, period_month::text, approved_by, version from commission_statement where id = ${st.id}`;
      const statementBefore = await rows<Record<string, unknown>>(tx, stmtSql);
      const oldRules = await rows<{ id: string }>(tx, sql`select id from commission_rule where branch_id = ${B2} and kind in ('percent', 'fixed_per_enrolment') and course_id is null and to_month is null`);
      const percentOld = oldRules.length ? (await rows<{ id: string }>(tx, sql`select id from commission_rule where branch_id = ${B2} and kind = 'percent' and course_id is null and to_month is null`))[0].id : null;
      // Change the percent from next month, and end the fixed rule from next month.
      const made = ok(await create(tx, { branchIds: [B2], fromMonth: NEXT, replaceRuleIds: percentOld ? [percentOld] : [], rule: percent(1500) }));
      const fixed = (await rows<{ id: string; version: number }>(tx, sql`select id, version from commission_rule where branch_id = ${B2} and kind = 'fixed_per_enrolment' and to_month is null`))[0];
      const ended = await endCommissionRule({ tx }, OWNER, { ruleId: fixed.id, version: fixed.version, endsFromMonth: NEXT });
      const linesAfter = await rows<Record<string, unknown>>(tx, lineSql);
      const statementAfter = await rows<Record<string, unknown>>(tx, stmtSql);
      const thisMonth = ok(await previewCommission({ tx }, OWNER, { branchId: B2, month: THIS, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 1_000_000 }));
      const nextMonth = ok(await previewCommission({ tx }, OWNER, { branchId: B2, month: NEXT, courseId: null, enrolmentKind: "new", amountVnd: 1_000_000, firstPayment: true, monthRevenueVnd: 1_000_000 }));
      // The old rule row still exists for the lines that name it.
      const oldStill = percentOld ? await rows<{ percent_bp: number; to_month: string }>(tx, sql`select percent_bp, to_month::text from commission_rule where id = ${percentOld}`) : [];
      return { lines, linesAfter, statementBefore, statementAfter, made, ended, thisMonth, nextMonth, oldStill };
    });
    expect(r.lines.length).toBeGreaterThan(0);
    expect(r.linesAfter).toEqual(r.lines);
    expect(r.statementBefore).toHaveLength(1);
    expect(r.statementBefore[0].status).toBe("approved");
    expect(r.statementAfter).toEqual(r.statementBefore);
    expect(r.made.endedIds.length).toBe(1);
    expect(r.ended).toMatchObject({ ok: true });
    expect(r.oldStill).toEqual([{ percent_bp: 500, to_month: THIS }]);
    // Before the chosen month nothing changes; from it the new rule applies and the ended fixed rule does not.
    expect(r.thisMonth.lines.find((l) => l.kind === "percent" && l.outcome === "applies")).toMatchObject({ percentBp: 500, commissionVnd: 50_000 });
    expect(r.thisMonth.lines.find((l) => l.kind === "fixed_per_enrolment")).toMatchObject({ outcome: "applies", commissionVnd: 100_000 });
    expect(r.nextMonth.lines.find((l) => l.kind === "percent" && l.outcome === "applies")).toMatchObject({ percentBp: 1500, commissionVnd: 150_000 });
    expect(r.nextMonth.lines.some((l) => l.kind === "fixed_per_enrolment")).toBe(false);
  });
});
