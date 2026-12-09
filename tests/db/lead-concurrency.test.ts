// Lead pipeline (issue #108): concurrent changes of one lead. moveLead locks the lead (FOR UPDATE)
// before it checks the version and the active enrolment, and markLeadEnrolled locks it before it
// decides whether to move it (lock order: student, then lead). Each case runs two real
// transactions on separate connections and COMMITS, so it puts the lead back and clears what it
// wrote through the owner role afterwards (committed lead.* audit entries would block the 0059
// down test otherwise).
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { createEnrolment } from "@/features/enrolments/service";
import { addDaysIso } from "@/features/leads/form";
import { enabledStages, moveLead } from "@/features/leads/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const owner = A.users.find((u) => u.role === "owner")!;
const ctx = {
  tenantId: A.id,
  userId: owner.id,
  role: "owner" as const,
  branchIds: A.branches.map((b) => b.id),
};
const LEADS = A.records.growth.leads;
const LEAD = LEADS[LEADS.length - 1];
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
}).format(new Date());

let app: { db: Db; close: () => Promise<void> };
let pg: ReturnType<typeof postgres>;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  pg = postgres(process.env.DATABASE_OWNER_URL!, {
    max: 1,
    onnotice: () => {},
  });
});
afterAll(async () => {
  await app?.close();
  await pg?.end();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

type LeadSnapshot = {
  stage: string;
  lost_reason: string | null;
  stage_changed_at: Date;
  version: number;
  updated_at: Date;
  student_status: string;
};

/**
 * Owner role in tenant A's context, so row security applies to every statement. Only the tables
 * whose policies deny DELETE (audit_log, lead_stage_event) are switched to NO FORCE for the
 * transaction, as tests/db/rollback-0059.ts does; a failure rolls the switch back too.
 */
async function asOwner(
  fn: (tx: postgres.TransactionSql) => Promise<void>,
  opts: { noForce?: string[] } = {},
) {
  await pg.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${A.id}, true),
                    set_config('app.actor_type', 'user', true),
                    set_config('app.role', 'owner', true),
                    set_config('app.user_id', ${owner.id}, true),
                    set_config('app.branch_ids', ${ctx.branchIds.join(",")}, true)`;
    for (const t of opts.noForce ?? [])
      await tx.unsafe(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await fn(tx);
    for (const t of opts.noForce ?? [])
      await tx.unsafe(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  });
}

async function snapshot(): Promise<LeadSnapshot> {
  let s!: LeadSnapshot;
  await asOwner(async (tx) => {
    [s] = await tx.unsafe<LeadSnapshot[]>(
      `select l.stage, l.lost_reason, l.stage_changed_at, l.version, l.updated_at, st.status as student_status
         from lead l join student st on st.id = l.student_id and st.tenant_id = l.tenant_id
        where l.student_id = $1`,
      [LEAD.studentId],
    );
  });
  return s;
}

async function restore(s: LeadSnapshot, since: Date) {
  await asOwner(
    async (tx) => {
      await tx.unsafe(
        `DELETE FROM enrolment WHERE student_id = $1 AND created_at >= $2`,
        [LEAD.studentId, since],
      );
      await tx.unsafe(
        `DELETE FROM lead_stage_event WHERE student_id = $1 AND kind = 'stage' AND occurred_at >= $2`,
        [LEAD.studentId, since],
      );
      // Only what this test's acting user wrote in tenant A.
      await tx.unsafe(
        `DELETE FROM audit_log WHERE tenant_id = $1 AND actor_user_id = ANY($2::uuid[])
            AND action IN ('lead.created', 'lead.moved', 'enrolment.created') AND occurred_at >= $3`,
        [A.id, [owner.id], since],
      );
      await tx.unsafe(`UPDATE student SET status = $2 WHERE id = $1`, [
        LEAD.studentId,
        s.student_status,
      ]);
      await tx.unsafe(`ALTER TABLE lead DISABLE TRIGGER USER`);
      await tx.unsafe(
        `UPDATE lead SET stage = $2, lost_reason = $3, stage_changed_at = $4, version = $5, updated_at = $6 WHERE student_id = $1`,
        [LEAD.studentId, s.stage, s.lost_reason, s.stage_changed_at, s.version, s.updated_at],
      );
      await tx.unsafe(`ALTER TABLE lead ENABLE TRIGGER USER`);
    },
    { noForce: ["audit_log", "lead_stage_event"] },
  );
}

async function state() {
  let r!: { stage: string; active: number };
  await asOwner(async (tx) => {
    [r] = await tx.unsafe<{ stage: string; active: number }[]>(
      `select l.stage, (select count(*)::int from enrolment e where e.student_id = l.student_id and e.status = 'active') as active
       from lead l where l.student_id = $1`,
      [LEAD.studentId],
    );
  });
  return r;
}

describe("concurrent changes of one lead (#108)", () => {
  it("two moves from the same version: the second gets conflict.stale after the first commits", async () => {
    const snap = await snapshot();
    const since = new Date(Date.now() - 1000);
    const release = gate();
    let first: Promise<void> | undefined;
    let secondTx: Promise<void> | undefined;
    try {
      let second = "";
      const firstDone = gate();
      first = withTenant(
        ctx,
        async (tx) => {
          const r = await moveLead({ tx }, ctx, {
            studentId: LEAD.studentId,
            version: snap.version,
            toStage: "lost",
            lostReason: "price",
          });
          expect(r.ok).toBe(true);
          firstDone.open();
          await release.opened; // hold the lock and the open transaction
        },
        app.db,
      );
      await Promise.race([firstDone.opened, first]); // `first` rejects when an assertion fails
      secondTx = withTenant(
        ctx,
        async (tx) => {
          const to = (await enabledStages(tx)).find(
            (s) => s !== "enrolled" && s !== "lost" && s !== snap.stage,
          )!;
          const r = await moveLead({ tx }, ctx, {
            studentId: LEAD.studentId,
            version: snap.version,
            toStage: to,
            lostReason: null,
          });
          second = r.ok ? "ok" : r.error.code;
        },
        app.db,
      );
      await sleep(300); // the second one is waiting for the lock
      expect(second).toBe("");
      release.open();
      await Promise.all([first, secondTx]);
      expect(second).toBe("conflict.stale");
      expect((await state()).stage).toBe("lost");
    } finally {
      release.open();
      await Promise.allSettled([first, secondTx]);
      await restore(snap, since);
    }
  });

  it("a move to lost racing an enrolment of an enrolled lead without active enrolment never ends enrolled-less", async () => {
    const snap = await snapshot();
    const since = new Date(Date.now() - 1000);
    const release = gate();
    let enrol: Promise<void> | undefined;
    let move: Promise<void> | undefined;
    try {
      // Setup: the lead is "enrolled" although its student has no active enrolment (the enrolment
      // was cancelled earlier).
      await asOwner(async (tx) => {
        await tx.unsafe(`ALTER TABLE lead DISABLE TRIGGER USER`);
        await tx.unsafe(
          `UPDATE lead SET stage = 'enrolled', lost_reason = NULL WHERE student_id = $1`,
          [LEAD.studentId],
        );
        await tx.unsafe(`ALTER TABLE lead ENABLE TRIGGER USER`);
      });
      const version = (await snapshot()).version;
      const enrolled = gate();
      enrol = withTenant(
        ctx,
        async (tx) => {
          const r = await createEnrolment({ tx }, ctx, {
            studentId: LEAD.studentId,
            courseId: SHARED.id,
            startDate: addDaysIso(TODAY, 7),
            salespersonUserId: "",
            overrideDuplicate: true,
          });
          expect(r.ok).toBe(true);
          enrolled.open();
          await release.opened; // the enrolment is not committed yet
        },
        app.db,
      );
      await Promise.race([enrolled.opened, enrol]); // `enrol` rejects when an assertion fails
      let moved = "";
      move = withTenant(
        ctx,
        async (tx) => {
          const r = await moveLead({ tx }, ctx, {
            studentId: LEAD.studentId,
            version,
            toStage: "lost",
            lostReason: "price",
          });
          moved = r.ok ? "ok" : r.error.code;
        },
        app.db,
      );
      await sleep(300); // the move is waiting for the lead lock
      expect(moved).toBe("");
      release.open();
      await Promise.all([enrol, move]);
      const end = await state();
      expect(moved).toBe("leads.has_active_enrolment");
      expect(end).toEqual({ stage: "enrolled", active: 1 });
    } finally {
      release.open();
      await Promise.allSettled([enrol, move]);
      await restore(snap, since);
    }
  });
});
