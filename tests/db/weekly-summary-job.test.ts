// The weekly owner summary job and delivery against the database (issue #162, ADR 0023): filing once per owner and week, who gets it, the
// cancel when switched off, and the rendered email holding no name of either center. As the APP role, fake email driver.
// Each case runs in one outer transaction that is rolled back (withSystemActor becomes a savepoint of it).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { clearEmailOutbox, readEmailOutbox } from "@/lib/messaging/email/outbox";
import { createFakeEmailChannel } from "@/lib/messaging/email/fake";
import { staffMessagePayload } from "@/lib/messaging/queue/queues";
import { deliverStaffMessage } from "@/lib/messaging/staff-message/deliver";
import { enqueueOwnerWeeklySummaries } from "@/lib/messaging/staff-message/enqueue";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { buildOwnerWeeklySummary } from "@/features/weekly-summary/service";
import { weeklySummaryInTx, renderWeeklySummaryEmail } from "../../src/jobs/weekly-summary";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  // Read once by env(): the flags the email's sections depend on.
  process.env.FEATURE_WEEKLY_SUMMARY = "on";
  process.env.FEATURE_OWNER_ALERTS = "on";
  process.env.FEATURE_OWNER_APPROVALS = "on";
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

const rows = async <T>(db: Db | Tx, q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      await setRequestContext(tx, system());
      result = await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

const jobs = (): StaffJobSender & { sent: number } => {
  const s = { sent: 0, async sendStaffDeliver() { s.sent += 1; } };
  return s;
};

/** The Monday of the last whole week in the tenant's calendar (the DB refuses a week that has not ended). */
function lastMonday(): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - sinceMonday - 7);
  return d.toISOString().slice(0, 10);
}

async function setUserStatus(tx: Tx, t: SeedTenant, userId: string, status: string) {
  const owner = userOf("owner", t);
  await setRequestContext(tx, { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) });
  await tx.execute(sql`update app_user set status = ${status} where id = ${userId}`);
  await setRequestContext(tx, system(t));
}

describe("enqueueOwnerWeeklySummaries", () => {
  it("two runs file one row per owner and send one job per row", async () => {
    const out = await scenario(async (tx) => {
      const j = jobs();
      const week = lastMonday();
      const first = await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: week }, j);
      const second = await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: week }, j);
      const filed = await rows<{ user_id: string }>(tx, sql`select user_id from staff_message where message_type = 'owner_weekly_summary' and period_start = ${week}::date`);
      return { first, second, filed, sent: j.sent };
    });
    const owners = A.users.filter((u) => u.role === "owner");
    expect(out.first).toBe(owners.length);
    expect(out.second).toBe(0);
    expect(out.filed.map((r) => r.user_id).sort()).toEqual(owners.map((o) => o.id).sort());
    expect(out.sent).toBe(owners.length);
  });

  it("files nothing for a disabled owner, a branch manager, an accountant or any other role", async () => {
    // A center keeps at least one active owner (app_user_last_owner_guard), so a second one stays active.
    const second = "00000000-0000-4000-8000-0000000162a2";
    const out = await scenario(async (tx) => {
      await setRequestContext(tx, { tenantId: A.id, userId: userOf("owner").id, role: "owner", branchIds: A.branches.map((b) => b.id) });
      await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
        values (${second}, ${A.id}, 'owner2@example.test', 'Chủ Mẫu Hai', 'owner', 'active')`);
      await setUserStatus(tx, A, userOf("owner").id, "disabled");
      const filed = await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: lastMonday() }, jobs());
      const to = await rows<{ user_id: string }>(tx, sql`select user_id from staff_message where message_type = 'owner_weekly_summary'`);
      return { filed, to: to.map((r) => r.user_id) };
    });
    expect(out).toEqual({ filed: 1, to: [second] });
    const others = await scenario(async (tx) => {
      await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: lastMonday() }, jobs());
      return rows<{ role: string }>(tx, sql`select u.role from staff_message m join app_user u on u.id = m.user_id where m.message_type = 'owner_weekly_summary'`);
    });
    expect(others.every((r) => r.role === "owner")).toBe(true);
  });

  it("a week the database has not seen end is refused by the measures function", async () => {
    await expect(
      scenario(async (tx) => {
        const next = new Date();
        next.setUTCDate(next.getUTCDate() + 14);
        const monday = new Date(next);
        monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
        await rows(tx, sql`select * from app_owner_weekly_summary_measures(${monday.toISOString().slice(0, 10)}::date)`);
      }),
    ).rejects.toThrow();
  });
});

describe("weeklySummaryInTx", () => {
  it("files nothing when the center's day and time have not come, and files once when they have", async () => {
    const out = await scenario(async (tx) => {
      const week = lastMonday();
      // Monday after `week`, 08:00 local (01:00 UTC) and the day before at the same time.
      const sendDay = new Date(`${week}T01:00:00Z`);
      sendDay.setUTCDate(sendDay.getUTCDate() + 7);
      const before = new Date(sendDay.getTime() - 24 * 3600 * 1000);
      const j = jobs();
      const early = await weeklySummaryInTx(tx, A.id, { now: () => before, jobs: j });
      const due = await weeklySummaryInTx(tx, A.id, { now: () => sendDay, jobs: j });
      const again = await weeklySummaryInTx(tx, A.id, { now: () => sendDay, jobs: j });
      return { early, due, again };
    });
    expect(out.early).toEqual({ due: 0, filed: 0 });
    expect(out.due.due).toBe(1);
    expect(out.due.filed).toBeGreaterThan(0);
    expect(out.again).toEqual({ due: 1, filed: 0 });
  });
});

describe("delivery of the weekly summary", () => {
  const deliverDeps = (tx: Tx, over: { now?: () => Date } = {}) => ({
    jobs: jobs(),
    now: over.now ?? (() => new Date()),
    getChannel: () => createFakeEmailChannel(true),
    renderers: { owner_weekly_summary: (m: Parameters<typeof renderWeeklySummaryEmail>[0], t: Tx) => renderWeeklySummaryEmail(m, t, { now: over.now }) },
    db: tx as unknown as Db,
  });

  it("sends the email to an owner, with the link to the overview", async () => {
    clearEmailOutbox();
    const out = await scenario(async (tx) => {
      await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: lastMonday() }, jobs());
      const [m] = await rows<{ id: string }>(tx, sql`select id from staff_message where message_type = 'owner_weekly_summary' limit 1`);
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, m.id), deliverDeps(tx));
      const [row] = await rows<{ status: string }>(tx, sql`select status from staff_message where id = ${m.id}`);
      return { outcome, status: row.status };
    });
    expect(out).toEqual({ outcome: "sent", status: "sent" });
    const mail = readEmailOutbox(A.id);
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toContain("/staff/overview");
  });

  it("is cancelled, not sent, when the center switched the summary off before delivery", async () => {
    clearEmailOutbox();
    const out = await scenario(async (tx) => {
      await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: lastMonday() }, jobs());
      const [m] = await rows<{ id: string }>(tx, sql`select id from staff_message where message_type = 'owner_weekly_summary' limit 1`);
      const owner = userOf("owner");
      await setRequestContext(tx, { tenantId: A.id, userId: owner.id, role: "owner", branchIds: A.branches.map((b) => b.id) });
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'summary.weekly.enabled', 'false'::jsonb)`);
      await setRequestContext(tx, system());
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, m.id), deliverDeps(tx));
      const [row] = await rows<{ status: string }>(tx, sql`select status from staff_message where id = ${m.id}`);
      return { outcome, status: row.status };
    });
    expect(out).toEqual({ outcome: "cancelled", status: "cancelled" });
    expect(readEmailOutbox(A.id)).toHaveLength(0);
  });

  it("is cancelled when a newer week has ended (the row is over a week old)", async () => {
    clearEmailOutbox();
    const out = await scenario(async (tx) => {
      await enqueueOwnerWeeklySummaries(tx, { tenantId: A.id, weekStart: lastMonday() }, jobs());
      const [m] = await rows<{ id: string }>(tx, sql`select id from staff_message where message_type = 'owner_weekly_summary' limit 1`);
      const later = new Date(Date.now() + 8 * 24 * 3600 * 1000);
      // The row is due "now"; only the renderer's own clock moves.
      const deps = deliverDeps(tx);
      deps.renderers = { owner_weekly_summary: (mm, t) => renderWeeklySummaryEmail(mm, t, { now: () => later }) };
      return deliverStaffMessage(staffMessagePayload(A.id, m.id), deps);
    });
    expect(out).toBe("cancelled");
  });

  it("the rendered email of the seed holds no student, guardian, teacher or staff name of either center", async () => {
    clearEmailOutbox();
    for (const t of [A, B]) {
      await scenario(async (tx) => {
        await setRequestContext(tx, system(t));
        await enqueueOwnerWeeklySummaries(tx, { tenantId: t.id, weekStart: lastMonday() }, jobs());
        const ids = await rows<{ id: string }>(tx, sql`select id from staff_message where message_type = 'owner_weekly_summary'`);
        for (const m of ids) await deliverStaffMessage(staffMessagePayload(t.id, m.id), deliverDeps(tx));
      });
    }
    const names = [A, B].flatMap((t) => [
      ...t.users.map((u) => u.fullName),
      ...t.records.guardians.map((g) => g.fullName),
      ...t.records.students.map((s) => s.fullName),
      ...t.records.schedule.teachers.map((x) => x.fullName),
    ]);
    expect(names.length).toBeGreaterThan(10);
    for (const t of [A, B]) {
      // One email per owner of the center: an empty outbox (delivery failed) must not pass.
      const owners = t.users.filter((u) => u.role === "owner").length;
      expect(readEmailOutbox(t.id)).toHaveLength(owners);
      for (const mail of readEmailOutbox(t.id)) {
        for (const name of names) {
          expect(mail.text.includes(name), `a name is in the email of ${t.name}`).toBe(false);
          expect(mail.subject.includes(name)).toBe(false);
        }
      }
    }
  });
});

describe("discount approvals in the email follow FEATURE_MANUAL_DISCOUNTS (ADR 0023 section 4)", () => {
  it("counts discounts as 0 while the flag is off, and as the database says while it is on", async () => {
    const out = await scenario(async (tx) => {
      const p = { tenantId: A.id, centerName: A.name, weekStart: lastMonday() };
      const on = await buildOwnerWeeklySummary(tx, p, { discountsEnabled: true });
      const off = await buildOwnerWeeklySummary(tx, p, { discountsEnabled: false });
      return { on: on.approvals!, off: off.approvals! };
    });
    expect(out.on.byType.discount).toBeGreaterThan(0);
    expect(out.off.byType.discount).toBe(0);
    expect(out.off.total).toBe(out.on.total - out.on.byType.discount);
    expect({ ...out.off.byType, discount: out.on.byType.discount }).toEqual(out.on.byType);
  });
});
