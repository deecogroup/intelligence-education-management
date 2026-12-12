// The daily tuition.reminders job and the owner's "Nhắc học phí" switch (issue #119, ADR 0011 §3g):
// the job files one message per due row (student request, occasion from the database), a second run
// files nothing, and a switched-off type is not filed; the switch is owner only and audited per
// type. Rolled-back transactions on the seeded database as the APP role.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { todayIn } from "@/lib/format/date";
import { tuitionRemindersTenant } from "@/jobs/tuition-reminders";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { setTuitionReminders, readTuitionRemindersEnabled } from "@/lib/settings/tuition-reminders";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const rec = A.records;
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
/** The signed-in staff context the services take (the helper below returns the wider request context). */
const actor = (role: StaffRole, t: Tenant = A) => staff(role, t) as unknown as PermissionContext & { userId: string };
const system = (t: Tenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
// E1: an enrolment at branch 1 with an unpaid second instalment (the seed's payments).
const E1 = rec.enrolments.find((e) => e.id === rec.payments.find((p) => p.branchId === B1)!.enrolmentId)!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const ymd = (d: string) => d.replaceAll("-", "");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const noJobs: JobSender = { sendDeliver: async () => {} } as unknown as JobSender;

/** As the owner: moves the last unpaid instalment of the enrolment to `due`; returns what is open on it. */
async function lastUnpaidOn(tx: Tx, enrolmentId: string, due: string): Promise<number> {
  await setRequestContext(tx, staff("owner"));
  const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(
    tx,
    sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`,
  );
  const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0];
  const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? due : x.due_date, amountVnd: Number(x.amount_vnd) }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
  const [o] = await rows<{ open: string | null }>(
    tx,
    sql`select sum(a.amount_vnd - a.paid_vnd - a.released_vnd)::text as open
          from app_payment_allocation_rows(array[${enrolmentId}]::uuid[]) a where a.status <> 'paid' and a.due_date = ${due}::date`,
  );
  return Number(o?.open ?? 0);
}

const filedFor = async (tx: Tx, type: string) => {
  await setRequestContext(tx, system());
  const r = await rows<{ occasion: string; recipient_kind: string }>(
    tx,
    sql`select occasion, recipient_kind from message where related_id = ${E1.id} and message_type = ${type} order by occasion`,
  );
  await setRequestContext(tx, staff("owner"));
  return r;
};

describe("daily tuition reminder job (#119)", () => {
  it("files a student-request reminder per due row with the database's occasion, nothing the second time", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await lastUnpaidOn(tx, E1.id, day(7));
      const first = await tuitionRemindersTenant(A.id, { jobs: noJobs, db: tx as unknown as Db });
      const rowsFiled = await filedFor(tx, "payment_reminder");
      const second = await tuitionRemindersTenant(A.id, { jobs: noJobs, db: tx as unknown as Db });
      return { first, second, rowsFiled };
    });
    expect(r.first.filed).toBeGreaterThanOrEqual(1);
    expect(r.first.due).toBeGreaterThanOrEqual(r.first.filed);
    expect(r.rowsFiled).toEqual([{ occasion: `d7_${ymd(day(7))}`, recipient_kind: "student" }]);
    expect(r.second).toEqual({ due: expect.any(Number), filed: 0 });
  });

  it("the owner's switch turns both types off (audited once per type) and the job then files none; on again restores them", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await lastUnpaidOn(tx, E1.id, day(7));
      const off = await setTuitionReminders({ tx }, actor("owner"), { enabled: false });
      const offAgain = await setTuitionReminders({ tx }, actor("owner"), { enabled: false });
      const enabledAfterOff = await readTuitionRemindersEnabled(tx);
      const whileOff = await tuitionRemindersTenant(A.id, { jobs: noJobs, db: tx as unknown as Db });
      await setRequestContext(tx, staff("owner"));
      const audit = await rows<{ entity_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select entity_id, data from audit_log where action = 'message_setting.changed' order by entity_id`,
      );
      const on = await setTuitionReminders({ tx }, actor("owner"), { enabled: true });
      const enabledAfterOn = await readTuitionRemindersEnabled(tx);
      const whenOn = await tuitionRemindersTenant(A.id, { jobs: noJobs, db: tx as unknown as Db });
      const bad = await setTuitionReminders({ tx }, actor("owner"), { enabled: "yes" });
      return { off, offAgain, enabledAfterOff, whileOff, audit, on, enabledAfterOn, whenOn, bad };
    });
    expect(r.off).toMatchObject({ ok: true, data: { enabled: false, changed: 2 } });
    expect(r.offAgain).toMatchObject({ ok: true, data: { changed: 0 } });
    expect(r.enabledAfterOff).toBe(false);
    expect(r.whileOff.filed).toBe(0);
    expect(r.audit.map((a) => a.entity_id)).toEqual(["overdue_reminder", "payment_reminder"]);
    expect(r.audit.every((a) => a.data.oldEnabled === true && a.data.newEnabled === false)).toBe(true);
    expect(r.on).toMatchObject({ ok: true, data: { enabled: true, changed: 2 } });
    expect(r.enabledAfterOn).toBe(true);
    expect(r.whenOn.filed).toBeGreaterThanOrEqual(1);
    expect(r.bad).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });

  it("only the owner may switch (a branch manager and every other role is refused); other centers are untouched", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const refused: Record<string, string> = {};
      for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as StaffRole[]) {
        await setRequestContext(tx, staff(role));
        try {
          await setTuitionReminders({ tx }, actor(role), { enabled: false });
          refused[role] = "allowed";
        } catch (e) {
          refused[role] = e instanceof ForbiddenError ? e.code : "other";
        }
      }
      await setRequestContext(tx, staff("owner"));
      await setTuitionReminders({ tx }, actor("owner"), { enabled: false });
      await setRequestContext(tx, staff("owner", B));
      return { refused, otherCenter: await readTuitionRemindersEnabled(tx) };
    });
    expect(Object.values(r.refused).every((v) => v === "auth.forbidden")).toBe(true);
    expect(r.otherCenter).toBe(true);
  });
});
