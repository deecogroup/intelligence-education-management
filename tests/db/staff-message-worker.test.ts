// The staff email worker against the database (issue #178, ADR 0011 §9), as the APP role with the
// fake email driver. Each case runs inside one outer transaction that is rolled back: the
// worker's own transactions (withSystemActor) become savepoints of it. Addresses are generated
// fake data from the seed.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { STAFF_MESSAGE_ERRORS, type StaffMessageType, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { clearEmailOutbox, readEmailOutbox } from "@/lib/messaging/email/outbox";
import { createFakeEmailChannel } from "@/lib/messaging/email/fake";
import type { EmailChannel, EmailChannelResult } from "@/lib/messaging/email/types";
import { staffMessagePayload, STAFF_MESSAGE_PAYLOAD_KEYS, type StaffMessagePayload } from "@/lib/messaging/queue/queues";
import { deliverStaffMessage, type StaffDeliverDeps } from "@/lib/messaging/staff-message/deliver";
import { enqueueStaffMessage, StaffEnqueueRefusedError } from "@/lib/messaging/staff-message/enqueue";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import type { StaffLinkMinters } from "@/lib/messaging/staff-message/minters";
import { markStaffSendUnknown, sweepStaffMessages } from "@/lib/messaging/staff-message/sweep";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
const staff = (role: StaffRole, t: SeedTenant = A): RequestContext => ({
  tenantId: t.id,
  userId: userOf(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : userOf(role, t).branchIds,
});
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      await setRequestContext(tx, system());
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

const T0 = new Date("2030-01-10T03:00:00Z");
const LINK = "https://example.test/set-password/FAKE-TOKEN-123";
const minters: StaffLinkMinters = {
  staff_invitation: async () => ({ link: LINK, validity: "7 ngày" }),
  password_reset: async () => ({ link: LINK, validity: "60 phút" }),
};

function recordingJobs(): StaffJobSender & { sent: { payload: StaffMessagePayload; startAfter?: Date }[] } {
  const sent: { payload: StaffMessagePayload; startAfter?: Date }[] = [];
  return {
    sent,
    async sendStaffDeliver(_tx, payload, startAfter) {
      sent.push({ payload, startAfter });
    },
  };
}

function scripted(answers: EmailChannelResult[]): EmailChannel & { calls: number } {
  const ch = {
    name: "smtp" as const,
    calls: 0,
    async send() {
      return answers[Math.min(ch.calls++, answers.length - 1)];
    },
  };
  return ch;
}

function deps(tx: Tx, over: Partial<StaffDeliverDeps> & { at?: Date } = {}) {
  const at = over.at ?? T0;
  return {
    jobs: (over.jobs ?? recordingJobs()) as ReturnType<typeof recordingJobs>,
    now: () => at,
    getChannel: over.getChannel ?? (() => createFakeEmailChannel(true)),
    minters: over.minters ?? minters,
    onUnexpectedError: over.onUnexpectedError,
    db: tx as unknown as Db,
  };
}

/** Puts the login of `role` in the status a type admits and files a message as the system actor. */
async function file(tx: Tx, type: StaffMessageType, role: StaffRole = "teacher", status?: string): Promise<string> {
  const u = userOf(role);
  // Only the owner changes a login (0118): as the owner, then back to the system actor.
  const owner = userOf("owner");
  await setRequestContext(tx, { tenantId: A.id, userId: owner.id, role: "owner", branchIds: A.branches.map((b) => b.id) });
  await tx.execute(sql`update app_user set status = ${status ?? (type === "staff_invitation" ? "invited" : "active")} where id = ${u.id}`);
  await setRequestContext(tx, system());
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into staff_message (tenant_id, message_type, user_id, send_after) values (${A.id}, ${type}, ${u.id}, ${T0.toISOString()}::timestamptz) returning id`,
  );
  return r.id;
}

type Row = {
  status: string;
  channel: string | null;
  attempts: number;
  last_error_code: string | null;
  send_after: Date;
  sent_at: Date | null;
  cost_vnd: string | null;
  provider_message_id: string | null;
};
const read = async (tx: Tx, id: string) =>
  (await rows<Row>(tx, sql`select status, channel, attempts, last_error_code, send_after, sent_at, cost_vnd::text, provider_message_id from staff_message where id = ${id}`))[0];

describe("deliverStaffMessage", () => {
  it("sends an invitation with the fake driver and records the delivery facts only", async () => {
    clearEmailOutbox();
    const out = await scenario(async (tx) => {
      const id = await file(tx, "staff_invitation");
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx));
      return { outcome, row: await read(tx, id), cols: await rows<{ column_name: string }>(tx, sql`select column_name from information_schema.columns where table_name = 'staff_message'`) };
    });
    expect(out.outcome).toBe("sent");
    expect(out.row).toMatchObject({ status: "sent", channel: "fake", attempts: 1, last_error_code: null, cost_vnd: "0" });
    expect(out.row.provider_message_id).toMatch(/^fake-email-/);
    const mail = readEmailOutbox(A.id);
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toContain(LINK);
    expect(mail[0].text).toContain(A.name);
    expect(out.cols.map((c) => c.column_name)).not.toEqual(expect.arrayContaining(["email", "text", "link", "body"]));
  });

  it("uses channel 'email' for a real driver and sends a password reset", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const ch = scripted([{ ok: true, providerMessageId: "prov-1", costVnd: 120 }]);
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { getChannel: () => ch }));
      return { outcome, row: await read(tx, id), calls: ch.calls };
    });
    expect(out.outcome).toBe("sent");
    expect(out.row).toMatchObject({ status: "sent", channel: "email", cost_vnd: "120", provider_message_id: "prov-1" });
    expect(out.calls).toBe(1);
  });

  it.each(["invalid_address", "fake_address_refused", "rejected"] as const)("fails at once on the permanent error %s", async (error) => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const jobs = recordingJobs();
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { jobs, getChannel: () => scripted([{ ok: false, error }]) }));
      return { outcome, row: await read(tx, id), jobs: jobs.sent.length };
    });
    expect(out.outcome).toBe("failed");
    expect(out.row).toMatchObject({ status: "failed", last_error_code: error, attempts: 1 });
    expect(out.jobs).toBe(0);
  });

  it("retries a transient failure after 1, 5 and 30 minutes, then fails with send_failed", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const ch = scripted([{ ok: false, error: "send_failed" }]);
      const jobs = recordingJobs();
      const steps: { outcome: string; status: string; attempts: number; waitMin: number }[] = [];
      let at = T0;
      for (let i = 0; i < 4; i++) {
        const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { jobs, at, getChannel: () => ch }));
        const row = await read(tx, id);
        steps.push({ outcome, status: row.status, attempts: row.attempts, waitMin: (new Date(row.send_after).getTime() - at.getTime()) / 60_000 });
        at = new Date(row.send_after);
      }
      return { steps, jobStarts: jobs.sent.map((j) => (j.startAfter!.getTime() - 0) ), row: await read(tx, id) };
    });
    expect(out.steps.map((s) => s.outcome)).toEqual(["retry_scheduled", "retry_scheduled", "retry_scheduled", "failed"]);
    expect(out.steps.slice(0, 3).map((s) => s.waitMin)).toEqual([1, 5, 30]);
    expect(out.jobStarts).toHaveLength(3);
    expect(out.row).toMatchObject({ status: "failed", last_error_code: "send_failed", attempts: 4 });
  });

  it("treats a throwing driver as a transient failure", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const ch: EmailChannel = { name: "smtp", send: async () => { throw new Error("to=someone@example.test body"); } };
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { getChannel: () => ch }));
      return { outcome, row: await read(tx, id) };
    });
    expect(out.outcome).toBe("retry_scheduled");
    expect(out.row).toMatchObject({ status: "queued", last_error_code: "send_failed" });
  });

  it("refuses a recipient whose status no longer admits the type, without sending", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "staff_invitation", "teacher", "active");
      const ch = scripted([{ ok: true, providerMessageId: "x", costVnd: 0 }]);
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { getChannel: () => ch }));
      return { outcome, row: await read(tx, id), calls: ch.calls };
    });
    expect(out.outcome).toBe("failed");
    expect(out.row).toMatchObject({ status: "failed", last_error_code: "recipient_not_allowed" });
    expect(out.calls).toBe(0);
  });

  it("fails with channel_not_configured when no email driver is set (final, no retry)", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const jobs = recordingJobs();
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { jobs, getChannel: () => null }));
      return { outcome, row: await read(tx, id), jobs: jobs.sent.length };
    });
    expect(out.outcome).toBe("failed");
    expect(out.row).toMatchObject({ status: "failed", last_error_code: "channel_not_configured", attempts: 0 });
    expect(out.jobs).toBe(0);
  });

  it("fails with internal_error, final, when no minter is registered for the type", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const ch = scripted([{ ok: true, providerMessageId: "x", costVnd: 0 }]);
      const names: string[] = [];
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { minters: {}, getChannel: () => ch, onUnexpectedError: (n) => names.push(n) }));
      return { outcome, row: await read(tx, id), calls: ch.calls, names };
    });
    expect(out.outcome).toBe("failed");
    expect(out.row).toMatchObject({ status: "failed", last_error_code: "internal_error", attempts: 1 });
    expect(out.calls).toBe(0);
    expect(out.names).toEqual(["NoMinterError"]);
  });

  it("records an unexpected error (a throwing minter) as an attempt on the retry schedule and rolls the minting back", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const jobs = recordingJobs();
      const bad: StaffLinkMinters = {
        password_reset: async (_id, t) => {
          await t.execute(sql`update staff_message set attempts = 9 where id = ${id}`);
          throw new Error("boom");
        },
      };
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { jobs, minters: bad }));
      return { outcome, row: await read(tx, id), jobs: jobs.sent.length };
    });
    expect(out.outcome).toBe("retry_scheduled");
    expect(out.row).toMatchObject({ status: "queued", last_error_code: "internal_error", attempts: 1 });
    expect(out.jobs).toBe(1);
  });

  it("does nothing for a row that is not queued, not due or not found", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      const jobs = recordingJobs();
      const early = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { jobs, at: new Date(T0.getTime() - 60_000) }));
      const first = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx));
      const again = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx));
      const unknown = await deliverStaffMessage(staffMessagePayload(A.id, "00000000-0000-4000-8000-000000000001"), deps(tx));
      return { early, first, again, unknown, rescheduled: jobs.sent.length };
    });
    expect(out).toEqual({ early: "not_due", first: "sent", again: "not_pending", unknown: "not_found", rescheduled: 1 });
  });

  it("refuses a job whose tenant is not the message's: the row is invisible, nothing is sent", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await file(tx, "password_reset");
      const ch = scripted([{ ok: true, providerMessageId: "x", costVnd: 0 }]);
      const outcome = await deliverStaffMessage(staffMessagePayload(B.id, id), deps(tx, { getChannel: () => ch }));
      await as(system());
      return { outcome, calls: ch.calls, row: await read(tx, id) };
    });
    expect(out.outcome).toBe("not_found");
    expect(out.calls).toBe(0);
    expect(out.row).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("takes the late outcome of a send_unknown row once, and nothing else", async () => {
    const out = await scenario(async (tx) => {
      const id = await file(tx, "password_reset");
      // The call outlives the sweeper: it marks the row while the channel call is in flight.
      const ch: EmailChannel = {
        name: "smtp",
        async send() {
          await tx.execute(sql`update staff_message set status = 'failed', last_error_code = 'send_unknown' where id = ${id}`);
          return { ok: true, providerMessageId: "late-1", costVnd: 5 };
        },
      };
      const outcome = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx, { getChannel: () => ch }));
      const again = await deliverStaffMessage(staffMessagePayload(A.id, id), deps(tx));
      return { outcome, again, row: await read(tx, id) };
    });
    expect(out.outcome).toBe("sent");
    expect(out.again).toBe("not_pending");
    expect(out.row).toMatchObject({ status: "sent", provider_message_id: "late-1", cost_vnd: "5", attempts: 1 });
  });
});

describe("sweep", () => {
  it("re-sends jobs for due queued rows only, and marks stale sending rows send_unknown without re-sending", async () => {
    const out = await scenario(async (tx) => {
      const due = await file(tx, "password_reset", "teacher");
      const later = await file(tx, "password_reset", "hr");
      await tx.execute(sql`update staff_message set send_after = ${new Date(T0.getTime() + 3600_000).toISOString()}::timestamptz where id = ${later}`);
      const stuck = await file(tx, "password_reset", "accountant");
      const fresh = await file(tx, "password_reset", "sales");
      await tx.execute(sql`update staff_message set status = 'sending', attempts = 1, channel = 'fake', last_attempt_at = ${new Date(T0.getTime() - 11 * 60_000).toISOString()}::timestamptz where id = ${stuck}`);
      await tx.execute(sql`update staff_message set status = 'sending', attempts = 1, channel = 'fake', last_attempt_at = ${new Date(T0.getTime() - 2 * 60_000).toISOString()}::timestamptz where id = ${fresh}`);
      const jobs = recordingJobs();
      const sent = await sweepStaffMessages(A.id, { jobs, now: () => T0, db: tx as unknown as Db });
      const unknown = await markStaffSendUnknown(A.id, { now: () => T0, db: tx as unknown as Db });
      const unknownAgain = await markStaffSendUnknown(A.id, { now: () => T0, db: tx as unknown as Db });
      const redo = await deliverStaffMessage(staffMessagePayload(A.id, stuck), deps(tx));
      return { sent, ids: jobs.sent.map((j) => j.payload.staffMessageId), due, unknown, unknownAgain, stuckRow: await read(tx, stuck), freshRow: await read(tx, fresh), redo };
    });
    expect(out.sent).toBe(1);
    expect(out.ids).toEqual([out.due]);
    expect(out.unknown).toBe(1);
    expect(out.unknownAgain).toBe(0);
    expect(out.stuckRow).toMatchObject({ status: "failed", last_error_code: "send_unknown" });
    expect(out.freshRow.status).toBe("sending");
    expect(out.redo).toBe("not_pending");
  });
});

describe("enqueueStaffMessage", () => {
  it("files the row and one job with ids only, for the system actor and for the owner's invitation", async () => {
    const out = await scenario(async (tx, as) => {
      const jobs = recordingJobs();
      const u = userOf("teacher");
      await as(system());
      const sysId = await enqueueStaffMessage(tx, system(), { type: "password_reset", userId: u.id }, jobs);
      await as(staff("owner"));
      const ownId = await enqueueStaffMessage(tx, staff("owner"), { type: "staff_invitation", userId: u.id }, jobs);
      const refusedType = await enqueueStaffMessage(tx, staff("owner"), { type: "password_reset", userId: u.id }, jobs).catch((e) => e);
      const refusedRole = await enqueueStaffMessage(tx, staff("hr"), { type: "staff_invitation", userId: u.id }, jobs).catch((e) => e);
      await as(system());
      const rowsOut = await rows<{ id: string; requested_by: string | null }>(tx, sql`select id, requested_by from staff_message where id in (${sysId}, ${ownId}) order by created_at`);
      return { jobs: jobs.sent, sysId, ownId, refusedType, refusedRole, rowsOut, ownerId: userOf("owner").id };
    });
    expect(out.jobs.map((j) => j.payload)).toEqual([
      { tenantId: A.id, staffMessageId: out.sysId },
      { tenantId: A.id, staffMessageId: out.ownId },
    ]);
    for (const j of out.jobs) expect(Object.keys(j.payload).sort()).toEqual([...STAFF_MESSAGE_PAYLOAD_KEYS].sort());
    expect(out.refusedType).toBeInstanceOf(StaffEnqueueRefusedError);
    expect(out.refusedRole).toBeInstanceOf(StaffEnqueueRefusedError);
    expect(out.rowsOut.find((r) => r.id === out.ownId)?.requested_by).toBe(out.ownerId);
  });
});

it("the error codes the worker writes are all in the shared list", () => {
  for (const c of ["channel_not_configured", "recipient_not_allowed", "internal_error", "send_unknown", "send_failed"]) {
    expect(STAFF_MESSAGE_ERRORS).toContain(c);
  }
});
