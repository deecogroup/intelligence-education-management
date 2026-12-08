// Portal absence form service (issue #97, src/features/portal-absence/service.ts) against the
// real database: the page's child selection, the preview (sessions, refusals, another family or
// center = not_found), and the submit (one report, its audit entry as the anonymous actor without
// the reason, one delivery job per confirmation; a repeat writes nothing; refusals). Runs as the
// APP role in the anonymous context of a portal request, as the page does. Every fixture is
// written as the seed owner inside a rolled-back transaction.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import {
  loadPortalAbsenceForm,
  previewPortalAbsence,
  submitPortalAbsence,
  type SubmitDeps,
} from "@/features/portal-absence/service";
import type { ReasonText } from "@/features/portal-absence/schema";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const ownerCtx = (t = A): UserContext => {
  const u = t.users.find((x) => x.role === "owner")!;
  return { tenantId: t.id, userId: u.id, role: "owner", branchIds: t.branches.map((b) => b.id) };
};
const anon = (t = A) => anonymousContext(t.id);
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const reasonText: ReasonText = {
  label: (c) => ({ sick: "Ốm", family: "Việc gia đình", travel: "Đi xa", other: "Lý do khác" })[c],
  withNote: (r, n) => `${r}: ${n}`,
};
const NOTE = "Sốt cao, nghỉ ở nhà (mẫu)";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>, c: RequestContext = ownerCtx()): Promise<void> {
  try {
    await withTenant(
      c,
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0107${String(++phoneSeq).padStart(6, "0")}`;

type Account = { tenantId: string; portalAccountId: string; kind: "guardian" | "student" };
type Fixture = {
  today: string;
  classId: string;
  guardian: Account;
  student: Account;
  /** The guardian's children (An on the roster, Bình in no class). */
  an: string;
  binh: string;
  /** Another family's child on the roster. */
  cuong: string;
  /** Adult student with their own account. */
  dung: string;
  /** Today, already started; tomorrow; today+3 (Cường marked present); today+5. */
  sToday: string;
  s1: string;
  s3: string;
  s5: string;
};

async function fixture(tx: Tx): Promise<Fixture> {
  await setRequestContext(tx, ownerCtx());
  const tag = `PAS-${randomUUID().slice(0, 6)}`;
  const { today, tz } = await one<{ today: string; tz: string }>(
    tx,
    sql`select (now() at time zone time_zone)::date::text as today, time_zone as tz from tenant`,
  );
  const classId = (
    await one<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
          values (${A.id}, ${B1}, ${COURSE.id}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`,
    )
  ).id;
  const roster = new Map<string, string>();
  const student = async (name: string, o: { phone?: string; placed?: boolean } = {}) => {
    const s = await one<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
          values (${A.id}, ${B1}, ${`PAS-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name},
                  ${o.phone ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`},
                  ${o.phone ?? null}, ${!!o.phone}) returning id`,
    );
    if (o.placed ?? true) {
      const e = await one<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${s.id}, ${COURSE.id}, '2020-01-01') returning id`,
      );
      const ce = await one<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            values (${A.id}, ${B1}, ${classId}, ${e.id}, ${s.id}, '2020-01-01') returning id`,
      );
      roster.set(s.id, ce.id);
    }
    return s.id;
  };
  const an = await student("Trần Văn An Dịch Vụ (Mẫu)");
  const binh = await student("Trần Thị Bình Dịch Vụ (Mẫu)", { placed: false });
  const cuong = await student("Lê Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Phạm Văn Dũng Tự Báo (Mẫu)", { phone: dungPhone });

  const gPhone = newPhone();
  const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Dịch Vụ (Mẫu)', ${gPhone}) returning id`);
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${g.id}, 'father')`);
  }
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${gPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${dung}, ${dungPhone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${dung})`);

  const session = async (seq: number, day: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            values (${A.id}, ${B1}, ${classId}, ${seq}, (${day}::date + time '18:00') at time zone ${tz},
                    (${day}::date + time '19:30') at time zone ${tz}, 'scheduled') returning id`,
      )
    ).id;
  const sToday = (
    await one<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
          select ${A.id}, ${B1}, ${classId}, 1, x.at, x.at + interval '90 minutes', 'scheduled'
            from (select greatest((${today}::date + time '00:00') at time zone ${tz}, now() - interval '1 minute') as at) x
          returning id`,
    )
  ).id;
  const s1 = await session(2, addDays(today, 1));
  const s3 = await session(3, addDays(today, 3));
  const s5 = await session(4, addDays(today, 5));
  await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                       values (${A.id}, ${B1}, ${s3}, ${classId}, ${roster.get(cuong)!}, ${cuong}, 'present')`);
  await setRequestContext(tx, anon());
  return {
    today,
    classId,
    guardian: { tenantId: A.id, portalAccountId: ga.id, kind: "guardian" },
    student: { tenantId: A.id, portalAccountId: sa.id, kind: "student" },
    an,
    binh,
    cuong,
    dung,
    sToday,
    s1,
    s3,
    s5,
  };
}

/** A family of Cường with its own account, to mark and report as another family. */
async function cuongAccount(tx: Tx, f: Fixture): Promise<Account> {
  await setRequestContext(tx, ownerCtx());
  const phone = newPhone();
  const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Nhà Khác (Mẫu)', ${phone}) returning id`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${f.cuong}, ${g.id}, 'mother')`);
  const pa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${phone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${pa.id}, ${f.cuong})`);
  await setRequestContext(tx, anon());
  return { tenantId: A.id, portalAccountId: pa.id, kind: "guardian" };
}

function deps(): SubmitDeps & { jobs: JobSender & { sendDeliver: ReturnType<typeof vi.fn> } } {
  return { reasonText, request: { requestId: "pas-test" }, jobs: { sendDeliver: vi.fn(async () => {}) } };
}

/** As the owner: what a submit left behind for the student. */
async function written(tx: Tx, studentId: string) {
  await setRequestContext(tx, ownerCtx());
  const reports = await rows<{ id: string; reason: string; source: string; from_date: string; to_date: string; portal_account_id: string }>(
    tx,
    sql`select id, reason, source, from_date::text, to_date::text, portal_account_id from absence_report
         where student_id = ${studentId} order by created_at, id`,
  );
  const messages = await rows<{ id: string; recipient_kind: string; related_id: string; status: string }>(
    tx,
    sql`select id, recipient_kind, related_id, status from message
         where student_id = ${studentId} and message_type = 'absence_confirmation' order by created_at, id`,
  );
  const audits = await rows<{ actor_type: string; actor_user_id: string | null; entity_id: string; branch_id: string | null; data: Record<string, unknown> }>(
    tx,
    sql`select actor_type, actor_user_id, entity_id, branch_id, data from audit_log
         where action = 'absence.recorded' and data->>'studentId' = ${studentId} order by occurred_at, id`,
  );
  await setRequestContext(tx, anon());
  return { reports, messages, audits };
}

describe("loadPortalAbsenceForm (#97 AC1, AC5)", () => {
  it("gives a parent their children with the switcher, a student only themself, and 404 for anyone else", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const g = await loadPortalAbsenceForm(tx, f.guardian, undefined);
      expect(g).toMatchObject({ status: "ok", kind: "guardian", showSwitcher: true, today: f.today });
      if (g.status !== "ok") throw new Error();
      expect(g.children.map((c) => c.studentId).sort()).toEqual([f.an, f.binh].sort());
      expect((await loadPortalAbsenceForm(tx, f.guardian, f.binh)).status).toBe("ok");
      expect(await loadPortalAbsenceForm(tx, f.guardian, f.cuong)).toEqual({ status: "not_found" });
      expect(await loadPortalAbsenceForm(tx, f.guardian, f.dung)).toEqual({ status: "not_found" });

      const s = await loadPortalAbsenceForm(tx, f.student, undefined);
      expect(s).toMatchObject({ status: "ok", kind: "student", showSwitcher: false, child: { studentId: f.dung } });
      expect(await loadPortalAbsenceForm(tx, f.student, f.an)).toEqual({ status: "not_found" });
    }, anon());
  });
});

describe("previewPortalAbsence (#97 AC2, AC4)", () => {
  it("lists the sessions of the dates in the center's time, reportable", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, 1), toDate: addDays(f.today, 5) });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.refusal).toBeNull();
      expect(r.data.sessions.map((s) => s.id)).toEqual([f.s1, f.s3, f.s5]);
      expect(r.data.sessions[0]).toMatchObject({
        date: addDays(f.today, 1),
        startTime: "18:00",
        endTime: "19:30",
        className: expect.stringMatching(/^Lớp PAS-/),
        attendanceTaken: false,
        started: false,
      });
      expect(r.data.sessions[0].weekday).toBeGreaterThanOrEqual(1);
    }, anon());
  });

  it("one day by default; days without sessions are an empty list (the form says so), not a refusal", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const one = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, 1), toDate: "" });
      expect(one.ok && one.data).toMatchObject({ fromDate: addDays(f.today, 1), toDate: addDays(f.today, 1), refusal: null });
      expect(one.ok && one.data.sessions.map((s) => s.id)).toEqual([f.s1]);
      const none = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, 2), toDate: addDays(f.today, 2) });
      expect(none.ok && none.data).toEqual({ fromDate: addDays(f.today, 2), toDate: addDays(f.today, 2), sessions: [], refusal: null });
      // A child in no class: also empty, and still their own child.
      const binh = await previewPortalAbsence(tx, f.guardian, { studentId: f.binh, fromDate: f.today, toDate: addDays(f.today, 5) });
      expect(binh.ok && binh.data.sessions).toEqual([]);
    }, anon());
  });

  it("previews the refusals: a past start day, a started session today, a marked session", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const past = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, -1), toDate: addDays(f.today, 1) });
      expect(past.ok && past.data.refusal).toBe("in_past");
      const started = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: f.today, toDate: addDays(f.today, 1) });
      expect(started.ok && started.data.refusal).toBe("session_started");
      expect(started.ok && started.data.sessions.map((s) => [s.id, s.started])).toEqual([
        [f.sToday, true],
        [f.s1, false],
      ]);
      const other = await cuongAccount(tx, f);
      const marked = await previewPortalAbsence(tx, other, { studentId: f.cuong, fromDate: addDays(f.today, 1), toDate: addDays(f.today, 3) });
      expect(marked.ok && marked.data.refusal).toBe("session_marked");
      expect(marked.ok && marked.data.sessions.find((s) => s.id === f.s3)?.attendanceTaken).toBe(true);
    }, anon());
  });

  it("answers not_found for another family's child, a student account's classmate, and in another center", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const input = (studentId: string) => ({ studentId, fromDate: addDays(f.today, 1), toDate: addDays(f.today, 3) });
      expect(await previewPortalAbsence(tx, f.guardian, input(f.cuong))).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await previewPortalAbsence(tx, f.student, input(f.an))).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await previewPortalAbsence(tx, f.guardian, input(randomUUID()))).toEqual({ ok: false, error: { code: "not_found" } });
      // The same account and child, asked in center B's context: nothing there.
      await setRequestContext(tx, anon(B));
      expect(await previewPortalAbsence(tx, { ...f.guardian, tenantId: B.id }, input(f.an))).toEqual({ ok: false, error: { code: "not_found" } });
    }, anon());
  });

  it("answers field errors for bad dates without asking the database", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const reversed = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, 2), toDate: addDays(f.today, 1) });
      expect(reversed).toEqual({ ok: false, error: { code: "validation.invalid", fields: { toDate: "absences.invalid_range" } } });
      const long = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: f.today, toDate: addDays(f.today, 62) });
      expect(long).toEqual({ ok: false, error: { code: "validation.invalid", fields: { toDate: "absences.range_too_long" } } });
      const missing = await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: "" });
      expect(missing.ok).toBe(false);
      expect(!missing.ok && missing.error.fields?.fromDate).toBe("validation.required");
    }, anon());
  });
});

describe("submitPortalAbsence (#97 AC3, AC4, AC5)", () => {
  it("records one portal report, audits it as the anonymous actor without the reason, and sends one job per confirmation", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const d = deps();
      const from = addDays(f.today, 1);
      const to = addDays(f.today, 3);
      const r = await submitPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: from, toDate: to, reasonChoice: "sick", reasonNote: `  ${NOTE} ` }, d);
      expect(r).toEqual({ ok: true, data: { kind: "recorded", fromDate: from, toDate: to, lessonCount: 2 } });

      const w = await written(tx, f.an);
      expect(w.reports).toHaveLength(1);
      expect(w.reports[0]).toMatchObject({ reason: `Ốm: ${NOTE}`, source: "portal", from_date: from, to_date: to, portal_account_id: f.guardian.portalAccountId });
      expect(w.messages).toHaveLength(1);
      expect(w.messages[0]).toMatchObject({ recipient_kind: "guardian", related_id: w.reports[0].id, status: "queued" });

      expect(w.audits).toHaveLength(1);
      expect(w.audits[0]).toMatchObject({ actor_type: "anonymous", actor_user_id: null, entity_id: w.reports[0].id, branch_id: B1 });
      expect(w.audits[0].data).toEqual({
        studentId: f.an,
        fromDate: from,
        toDate: to,
        mergedCount: 0,
        mergedIds: [],
        lessonCount: 2,
        source: "portal",
        portalAccountId: f.guardian.portalAccountId,
      });
      expect(JSON.stringify(w.audits[0].data)).not.toContain("Sốt");

      expect(d.jobs.sendDeliver).toHaveBeenCalledTimes(1);
      expect(d.jobs.sendDeliver.mock.calls[0][0]).toBe(tx);
      expect(d.jobs.sendDeliver.mock.calls[0][1]).toEqual({ tenantId: A.id, messageId: w.messages[0].id });
    }, anon());
  });

  it("a repeated submit shows the same success and writes, audits and sends nothing", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const input = { studentId: f.an, fromDate: addDays(f.today, 1), toDate: "", reasonChoice: "family", reasonNote: "" };
      const first = await submitPortalAbsence(tx, f.guardian, input, deps());
      const d = deps();
      const again = await submitPortalAbsence(tx, f.guardian, input, d);
      expect(again).toEqual(first);
      expect(again).toEqual({ ok: true, data: { kind: "recorded", fromDate: addDays(f.today, 1), toDate: addDays(f.today, 1), lessonCount: 1 } });
      expect(d.jobs.sendDeliver).not.toHaveBeenCalled();
      const w = await written(tx, f.an);
      expect(w.reports.map((x) => x.reason)).toEqual(["Việc gia đình"]);
      expect(w.messages).toHaveLength(1);
      expect(w.audits).toHaveLength(1);
    }, anon());
  });

  it("records dates without sessions too (lessonCount 0)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await submitPortalAbsence(tx, f.guardian, { studentId: f.binh, fromDate: addDays(f.today, 1), reasonChoice: "travel" }, deps());
      expect(r).toEqual({ ok: true, data: { kind: "recorded", fromDate: addDays(f.today, 1), toDate: addDays(f.today, 1), lessonCount: 0 } });
    }, anon());
  });

  it("refuses a past start, a started session and a marked one, asking to contact the center; nothing is written", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const d = deps();
      const base = { studentId: f.an, reasonChoice: "sick" };
      expect(await submitPortalAbsence(tx, f.guardian, { ...base, fromDate: addDays(f.today, -1), toDate: addDays(f.today, 1) }, d)).toEqual({
        ok: true,
        data: { kind: "refused", refusal: "in_past" },
      });
      expect(await submitPortalAbsence(tx, f.guardian, { ...base, fromDate: f.today }, d)).toEqual({
        ok: true,
        data: { kind: "refused", refusal: "session_started" },
      });
      const other = await cuongAccount(tx, f);
      expect(await submitPortalAbsence(tx, other, { ...base, studentId: f.cuong, fromDate: addDays(f.today, 3) }, d)).toEqual({
        ok: true,
        data: { kind: "refused", refusal: "session_marked" },
      });
      expect(d.jobs.sendDeliver).not.toHaveBeenCalled();
      for (const s of [f.an, f.cuong]) {
        const w = await written(tx, s);
        expect([w.reports.length, w.messages.length, w.audits.length]).toEqual([0, 0, 0]);
      }
    }, anon());
  });

  it("answers not_found for another family's child and another center, writing nothing", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const d = deps();
      const input = { studentId: f.cuong, fromDate: addDays(f.today, 1), reasonChoice: "sick" };
      expect(await submitPortalAbsence(tx, f.guardian, input, d)).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await submitPortalAbsence(tx, f.student, { ...input, studentId: f.an }, d)).toEqual({ ok: false, error: { code: "not_found" } });
      await setRequestContext(tx, anon(B));
      expect(await submitPortalAbsence(tx, { ...f.guardian, tenantId: B.id }, { ...input, studentId: f.an }, d)).toEqual({ ok: false, error: { code: "not_found" } });
      await setRequestContext(tx, anon());
      expect(d.jobs.sendDeliver).not.toHaveBeenCalled();
      for (const s of [f.an, f.cuong]) expect((await written(tx, s)).reports).toHaveLength(0);
    }, anon());
  });

  it("answers field errors for a missing reason, “other” without text, and bad dates", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const d = deps();
      const base = { studentId: f.an, fromDate: addDays(f.today, 1) };
      const noReason = await submitPortalAbsence(tx, f.guardian, base, d);
      expect(!noReason.ok && noReason.error.fields).toEqual({ reasonChoice: "validation.required" });
      const other = await submitPortalAbsence(tx, f.guardian, { ...base, reasonChoice: "other", reasonNote: "​ " }, d);
      expect(!other.ok && other.error.fields).toEqual({ reasonNote: "validation.required" });
      const reversed = await submitPortalAbsence(tx, f.guardian, { ...base, toDate: f.today, reasonChoice: "sick" }, d);
      expect(!reversed.ok && reversed.error.fields).toEqual({ toDate: "absences.invalid_range" });
      expect((await written(tx, f.an)).reports).toHaveLength(0);
    }, anon());
  });

  it("a student account reports for themself (AC5); the confirmation goes to the student", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const d = deps();
      const r = await submitPortalAbsence(tx, f.student, { studentId: f.dung, fromDate: addDays(f.today, 5), reasonChoice: "other", reasonNote: "Đi thi (mẫu)" }, d);
      expect(r).toEqual({ ok: true, data: { kind: "recorded", fromDate: addDays(f.today, 5), toDate: addDays(f.today, 5), lessonCount: 1 } });
      const w = await written(tx, f.dung);
      expect(w.reports[0].reason).toBe("Lý do khác: Đi thi (mẫu)");
      expect(w.messages.map((m) => m.recipient_kind)).toEqual(["student"]);
      expect(w.audits[0].data).toMatchObject({ portalAccountId: f.student.portalAccountId, source: "portal" });
      expect(d.jobs.sendDeliver).toHaveBeenCalledTimes(1);
    }, anon());
  });
});

describe("start-date horizon (#97, defaults row 99)", () => {
  const setHorizon = async (tx: Tx, days: unknown) => {
    await setRequestContext(tx, ownerCtx());
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'absence.portal_max_days_ahead', ${JSON.stringify(days)}::jsonb)`);
    await setRequestContext(tx, anon());
  };
  it("refuses a start date beyond 365 days by default, on the preview and the submit, writing nothing", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const far = addDays(f.today, 366);
      const fields = { fromDate: "absences.too_far_ahead" };
      expect(await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: far })).toMatchObject({ ok: false, error: { fields } });
      const d = deps();
      const r = await submitPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: far, reasonChoice: "sick" }, d);
      expect(r).toMatchObject({ ok: false, error: { fields } });
      expect(d.jobs.sendDeliver).not.toHaveBeenCalled();
      expect((await written(tx, f.an)).reports).toHaveLength(0);
      expect((await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, 365) })).ok).toBe(true);
    }, anon());
  });
  it("follows the tenant setting, and a malformed value falls back to 365", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await setHorizon(tx, 30);
      const at = (n: number) => previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, n) });
      expect((await at(30)).ok).toBe(true);
      expect(await at(31)).toMatchObject({ ok: false, error: { fields: { fromDate: "absences.too_far_ahead" } } });
    }, anon());
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await setHorizon(tx, "soon");
      expect((await previewPortalAbsence(tx, f.guardian, { studentId: f.an, fromDate: addDays(f.today, 365) })).ok).toBe(true);
    }, anon());
  });
});
