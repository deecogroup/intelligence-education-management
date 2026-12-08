// Recording payments (issue #84, migration 0038), against the seeded database as the APP role
// (iem_app) unless stated otherwise. Tests run in rolled-back transactions. Concurrency (the
// enrolment lock, an overpayment race) is tested with two connections in
// tests/db/payment-schedule.test.ts.
// * AC1: payments name no instalment; app_payment_allocation() applies them oldest first.
// * AC2: more than the balance is refused (payment_overpayment) unless confirmed; the surplus is
//   a credit (negative balance).
// * AC5: paid_at in the future refused; more than payments.backdate_note_days (default 30) days
//   ago needs a note; the note is trimmed, at most 500 characters, never changed, never audited.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withSystemActor, withTenant } from "@/db/tenant";
import { getInstalmentAllocation, paymentErrorFigures, recordPayment } from "@/modules/records/payments";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({ tenantId: A.id, userId: userId(role), role, branchIds });
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PRICE1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!.agreedPriceVnd;
const FIRST1 = PAY1.instalments[0].amountVnd; // paid in full by the seed payment
const SECOND1 = PAY1.instalments[1].amountVnd;
const BALANCE1 = PRICE1 - FIRST1;
const DAY = 24 * 3600_000;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; detail?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string; detail?: string };
    return { code: c.code, constraint: c.constraint_name, detail: c.detail, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

type Recorded = { payment_id: string; receipt_number: string; replayed: boolean; balance_vnd: string | null };
const record = (
  enrolmentId: string,
  amount: number,
  opts: { key?: string; paidAt?: Date | string; note?: string | null; allow?: boolean | null } = {},
) => {
  const paidAt = opts.paidAt instanceof Date ? opts.paidAt.toISOString() : (opts.paidAt ?? new Date(Date.now() - 60_000).toISOString());
  return sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${paidAt}::timestamptz,
               ${opts.note ?? null}::text, ${opts.allow === undefined ? false : opts.allow}::boolean, ${opts.key ?? crypto.randomUUID()}::uuid)`;
};
type Alloc = { payment_schedule_id: string; sequence: number; amount_vnd: string; paid_vnd: string; status: string };
const allocation = (ids: string[]) =>
  sql`select payment_schedule_id, sequence, amount_vnd, paid_vnd, status from app_payment_allocation(${`{${ids.join(",")}}`}::uuid[])`;
const paidOf = async (tx: Tx) => (await rows<Alloc>(tx, allocation([PAY1.enrolmentId]))).map((a) => [Number(a.paid_vnd), a.status]);

describe("app_payment_allocation (AC1: oldest unpaid instalment first)", () => {
  it("applies the enrolment's payments to the instalments in order, whatever the payment order", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const seeded = await paidOf(tx);
      const [p1] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 1000));
      const partly = await paidOf(tx);
      const [p2] = await rows<Recorded>(tx, record(PAY1.enrolmentId, SECOND1 - 1000));
      const paid = await paidOf(tx);
      const legacy = await rows<{ s: string | null }>(
        tx,
        sql`select payment_schedule_id as s from payment where id in (${p1.payment_id}, ${p2.payment_id})`,
      );
      return { seeded, partly, paid, legacy };
    });
    expect(r.seeded).toEqual([
      [FIRST1, "paid"],
      [0, "unpaid"],
    ]);
    expect(r.partly).toEqual([
      [FIRST1, "paid"],
      [1000, "partly_paid"],
    ]);
    expect(r.paid).toEqual([
      [FIRST1, "paid"],
      [SECOND1, "paid"],
    ]);
    expect(r.legacy).toEqual([{ s: null }, { s: null }]); // new payments name no instalment
  });

  it("voided payments do not count, and the surplus is never put on an instalment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<Recorded>(tx, record(PAY1.enrolmentId, BALANCE1 + 5000, { allow: true }));
      const over = await paidOf(tx);
      await rows(tx, sql`select * from app_void_payment(${p.payment_id}::uuid, 'Nhập sai')`);
      return { p, over, after: await paidOf(tx) };
    });
    expect(r.p.balance_vnd).toBe("-5000");
    expect(r.over).toEqual([
      [FIRST1, "paid"],
      [SECOND1, "paid"],
    ]);
    expect(r.after).toEqual([
      [FIRST1, "paid"],
      [0, "unpaid"],
    ]);
  });

  it.each(["teacher", "hr"] as const)("%s gets zero rows", async (role) => {
    expect(await inRollback(ctx(role), (tx) => rows(tx, allocation([PAY1.enrolmentId])))).toEqual([]);
  });

  it("anonymous, system and other-branch contexts get zero rows; more than 1000 ids is 54000", async () => {
    const anon = await inRollback(anonymousContext(A.id), (tx) => rows(tx, allocation([PAY1.enrolmentId])));
    let sys: unknown[] = [];
    await withSystemActor(
      A.id,
      async (tx) => {
        sys = await rows(tx, allocation([PAY1.enrolmentId]));
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    const otherBranch = await inRollback(ctx("sales", [B2]), (tx) => rows(tx, allocation([PAY1.enrolmentId])));
    const tooMany = await inRollback(ctx("owner"), (tx) => fails(tx, allocation(Array.from({ length: 1001 }, () => crypto.randomUUID()))));
    expect(anon).toEqual([]);
    expect(sys).toEqual([]);
    expect(otherBranch).toEqual([]);
    expect(tooMany.code).toBe("54000");
  });

  it("getInstalmentAllocation maps the rows and drops ids that are not UUIDs", async () => {
    const r = await inRollback(ctx("owner"), (tx) => getInstalmentAllocation(tx, ["x", PAY1.enrolmentId]));
    expect([...r.keys()]).toEqual([PAY1.enrolmentId]);
    expect(r.get(PAY1.enrolmentId)!.map((i) => [i.sequence, i.amountVnd, i.paidVnd, i.paid])).toEqual([
      [1, FIRST1, FIRST1, "paid"],
      [2, SECOND1, 0, "unpaid"],
    ]);
  });
});

describe("overpayment (AC2)", () => {
  it("more than the balance is refused without the confirmation, with the balance in DETAIL", async () => {
    const r = await inRollback(ctx("sales", [B1]), async (tx) => ({
      over: await fails(tx, record(PAY1.enrolmentId, BALANCE1 + 1)),
      nullFlag: await fails(tx, record(PAY1.enrolmentId, BALANCE1 + 1, { allow: null })),
      exact: (await rows<Recorded>(tx, record(PAY1.enrolmentId, BALANCE1)))[0],
      afterPaid: await fails(tx, record(PAY1.enrolmentId, 1)),
    }));
    expect(r.over).toMatchObject({ code: "23514", constraint: "payment_overpayment", detail: `balance_vnd=${BALANCE1}` });
    expect(r.nullFlag).toMatchObject({ code: "23514", constraint: "payment_overpayment" });
    expect(r.exact.balance_vnd).toBe("0");
    expect(r.afterPaid).toMatchObject({ code: "23514", constraint: "payment_overpayment", detail: "balance_vnd=0" });
  });

  it("with the confirmation the surplus is kept as a credit (negative balance, status paid)", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [p] = await rows<Recorded>(tx, record(PAY1.enrolmentId, BALANCE1 + 20_000, { allow: true }));
      const [st] = await rows<{ balance_vnd: string; status: string }>(tx, sql`select balance_vnd, status from app_tuition_status(array[${PAY1.enrolmentId}]::uuid[])`);
      const credit = await fails(tx, record(PAY1.enrolmentId, 1));
      return { p, st, credit };
    });
    expect(r.p).toMatchObject({ replayed: false, balance_vnd: "-20000" });
    expect(r.st).toEqual({ balance_vnd: "-20000", status: "paid" });
    expect(r.credit).toMatchObject({ constraint: "payment_overpayment", detail: "balance_vnd=-20000" });
  });

  it("an enrolment without an agreed price is not checked (no balance) and returns a null balance", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const student = A.records.students.find((s) => s.branchId === B1 && s.status === "lead")!;
      const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${student.id}, ${course.id}, '2027-01-04') returning id`,
      );
      return rows<Recorded>(tx, record(e.id, 5_000_000));
    });
    expect(r).toEqual([expect.objectContaining({ replayed: false, balance_vnd: null })]);
  });

  it("a replay does not need the confirmation again (the flag is not stored)", async () => {
    const key = crypto.randomUUID();
    const paidAt = new Date(Date.now() - 60_000);
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [first] = await rows<Recorded>(tx, record(PAY1.enrolmentId, BALANCE1 + 1000, { key, paidAt, allow: true }));
      const [again] = await rows<Recorded>(tx, record(PAY1.enrolmentId, BALANCE1 + 1000, { key, paidAt, allow: false }));
      return { first, again };
    });
    expect(r.again).toEqual({ ...r.first, replayed: true, balance_vnd: "-1000" });
  });
});

describe("payment date and note (AC5)", () => {
  it("a date in the future is refused; more than 30 days ago needs a note (tenant setting)", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => ({
      future: await fails(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() + 3600_000) })),
      thirtyDays: (await rows(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() - 30 * DAY + 3600_000) }))).length,
      older: await fails(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() - 32 * DAY) })),
      blankNote: await fails(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() - 32 * DAY), note: "   " })),
      withNote: (await rows(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() - 32 * DAY), note: "Thu tiền mặt, nhập muộn" }))).length,
    }));
    expect(r.future).toMatchObject({ code: "23514", constraint: "payment_paid_at_check" });
    expect(r.thirtyDays).toBe(1);
    expect(r.older).toMatchObject({ code: "23514", constraint: "payment_note_required", detail: "backdate_note_days=30" });
    expect(r.blankNote).toMatchObject({ constraint: "payment_note_required" });
    expect(r.withNote).toBe(1);
  });

  it("payments.backdate_note_days changes the limit; a malformed value raises 22023", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.backdate_note_days", 3);
      const fourDays = await fails(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() - 4 * DAY) }));
      const twoDays = (await rows(tx, record(PAY1.enrolmentId, 1000, { paidAt: new Date(Date.now() - 2 * DAY) }))).length;
      const bad: Record<string, string | undefined> = {};
      for (const v of ["30", -1, 3651, 1.5, [30]]) {
        await setSetting(tx, "payments.backdate_note_days", v);
        bad[JSON.stringify(v)] = (await fails(tx, record(PAY1.enrolmentId, 1000))).code;
      }
      return { fourDays, twoDays, bad };
    });
    expect(r.fourDays).toMatchObject({ constraint: "payment_note_required", detail: "backdate_note_days=3" });
    expect(r.twoDays).toBe(1);
    expect(Object.values(r.bad)).toEqual(["22023", "22023", "22023", "22023", "22023"]);
  });

  it("the note is trimmed, at most 500 characters, part of the idempotent input, and never changes", async () => {
    const key = crypto.randomUUID();
    const paidAt = new Date(Date.now() - 60_000);
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [p] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 1000, { key, paidAt, note: "  Phụ huynh chuyển khoản  " }));
      const [{ note }] = await rows<{ note: string }>(tx, sql`select note from payment where id = ${p.payment_id}`);
      const [replay] = await rows<Recorded>(tx, record(PAY1.enrolmentId, 1000, { key, paidAt, note: "Phụ huynh chuyển khoản" }));
      const otherNote = await fails(tx, record(PAY1.enrolmentId, 1000, { key, paidAt, note: "Khác" }));
      const long = await fails(tx, record(PAY1.enrolmentId, 1000, { note: "x".repeat(501) }));
      const max = (await rows(tx, record(PAY1.enrolmentId, 1000, { note: `  ${"x".repeat(500)}  ` }))).length;
      return { p, note, replay, otherNote, long, max };
    });
    expect(r.note).toBe("Phụ huynh chuyển khoản");
    expect(r.replay).toMatchObject({ payment_id: r.p.payment_id, replayed: true });
    expect(r.otherNote).toMatchObject({ code: "23505", constraint: "payment_idempotency_mismatch" });
    expect(r.long).toMatchObject({ code: "23514", constraint: "payment_note_check" });
    expect(r.max).toBe(1);
  });

  it("the app cannot write a note; even the owner role cannot change one (payment_guard)", async () => {
    const appTry = await inRollback(ctx("owner"), (tx) => fails(tx, sql`update payment set note = 'x' where enrolment_id = ${PAY1.enrolmentId}`));
    expect(appTry.code).toBe("42501");
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let err: { code?: string; constraint_name?: string } | undefined;
    try {
      await s.begin(async (tx) => {
        await tx.unsafe(`ALTER TABLE payment NO FORCE ROW LEVEL SECURITY`);
        try {
          await tx`update payment set note = 'changed' where enrolment_id = ${PAY1.enrolmentId}`;
        } catch (e) {
          err = e as typeof err;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(err).toMatchObject({ code: "23514", constraint_name: "payment_immutable" });
  });
});

describe("recordPayment wrapper (src/modules/records/payments.ts)", () => {
  it("passes the note and the confirmation, returns the balance, and audits only the note's presence", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const base = { enrolmentId: PAY1.enrolmentId, method: "cash" as const, paidAt: new Date(Date.now() - 40 * DAY) };
      let refused: unknown;
      await tx
        .transaction(async (sp) => {
          await recordPayment(sp, { ...base, amountVnd: BALANCE1 + 500, note: "Đóng dư, giữ làm tiền thừa", idempotencyKey: crypto.randomUUID() });
        })
        .catch((e) => (refused = e));
      const saved = await recordPayment(tx, {
        ...base,
        amountVnd: BALANCE1 + 500,
        note: "Đóng dư, giữ làm tiền thừa",
        allowOverpayment: true,
        idempotencyKey: crypto.randomUUID(),
      });
      const audit = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'payment.recorded' and entity_id = ${saved.paymentId}`);
      return { refused, saved, audit };
    });
    expect(paymentErrorFigures(r.refused)).toEqual({ balanceVnd: BALANCE1 });
    expect(r.saved).toMatchObject({ replayed: false, balanceVnd: -500 });
    expect(r.audit).toEqual([
      { data: { enrolmentId: PAY1.enrolmentId, amountVnd: BALANCE1 + 500, method: "cash", annotated: true, overpaid: true } },
    ]);
    expect(JSON.stringify(r.audit)).not.toContain("tiền thừa");
  });

  it("paymentErrorFigures reads the backdate limit and ignores other errors", () => {
    expect(paymentErrorFigures({ cause: { detail: "backdate_note_days=30" } })).toEqual({ backdateNoteDays: 30 });
    expect(paymentErrorFigures({ detail: "balance_vnd=-1500" })).toEqual({ balanceVnd: -1500 });
    expect(paymentErrorFigures(new Error("x"))).toEqual({});
    expect(paymentErrorFigures(null)).toEqual({});
  });

  it("teacher and HR cannot record (42501, before the enrolment is looked up)", async () => {
    for (const role of ["teacher", "hr"] as const) {
      const f = await inRollback(ctx(role), (tx) => fails(tx, record(PAY1.enrolmentId, 1000)));
      expect(f).toMatchObject({ code: "42501", constraint: "payment_record_role" });
    }
  });
});

describe("rollback of 0038 (drizzle/down/0038_payment_record.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0038_payment_record.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0038_payment_record.sql"), "utf8");

  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) => ({
    note: (await tx`select count(*)::int as n from information_schema.columns where table_name = 'payment' and column_name = 'note'`)[0].n as number,
    record: ((await tx`select pg_get_function_identity_arguments(oid) as a from pg_proc where proname = 'app_record_payment'`) as { a: string }[]).map((x) => x.a),
    fns: (await tx`select count(*)::int as n from pg_proc where proname in ('app_payment_allocation', 'app_payment_backdate_note_days')`)[0].n as number,
    guardPaid: ((await tx`select prosrc from pg_proc where proname = 'payment_schedule_guard'`)[0].prosrc as string).includes("payment_schedule_below_paid"),
  });

  it("runs down (0036 behaviour back) and up again", async () => {
    const r = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { before, down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    const on = {
      note: 1,
      record: ["p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid"],
      fns: 2,
      guardPaid: false,
    };
    expect(r).toEqual({
      before: on,
      down: {
        note: 0,
        record: ["p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_payment_schedule_id uuid, p_idempotency_key uuid"],
        fns: 0,
        guardPaid: true,
      },
      up: on,
    });
  });

  it("refuses while a payment has a note", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE payment NO FORCE ROW LEVEL SECURITY; ALTER TABLE payment DISABLE TRIGGER payment_guard;
                       UPDATE payment SET note = 'x' WHERE id = (SELECT id FROM payment LIMIT 1);
                       ALTER TABLE payment ENABLE TRIGGER payment_guard;`);
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/payments with a note exist/);
  });
});
