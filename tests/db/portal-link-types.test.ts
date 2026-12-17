// Which message types get a signed portal link (issue #464; drizzle/0142_portal_link_class_change.sql;
// architecture.md §4 "Migrated: portal links of class change messages (#464)"). 0135 (#378) added
// class_change to PORTAL_LINK_MESSAGE_TYPES and to the portal account read of
// app_message_render_values but never to app_portal_link_create, so class change messages went out
// with the plain portal address. Covers:
// - the guard: the type lists of the live app_portal_link_create and of the portal account read in
//   app_message_render_values both equal PORTAL_LINK_MESSAGE_TYPES (a later migration that restates
//   an older body, or a new app type without its migration, fails here);
// - a class change message through the worker: the channel gets a signed link that opens the
//   portal schedule of the recipient's account;
// - the rollback of 0142 (0139's body back verbatim) and its place in the chain.
// Runs as the APP role (the rollback as the owner role); every case rolls back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { MESSAGE_TYPES } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { PORTAL_LINK_MESSAGE_TYPES, hashPortalLinkToken, redactPortalLinkTokens } from "@/lib/auth/portal/link-contract";
import { todayIn } from "@/lib/format/date";
import { createFakeQueueChannel, type QueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0139, REAPPLY_0139, ROLLBACK_0139, UP_0139 } from "./rollback-0139";
import { DOWN_0140, REAPPLY_0140, ROLLBACK_0140, UP_0140 } from "./rollback-0140";
import { DOWN_0142, REAPPLY_0142, ROLLBACK_0142, UP_0142 } from "./rollback-0142";
import { REAPPLY_0143, ROLLBACK_0143 } from "./rollback-0143";

const [A] = SEED_TENANTS;
const portal = A.records.portalAccount;
const [starters] = A.records.courses;
const [T1] = A.records.schedule.teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const d = (n: number) => addDays(TODAY, n);
const ROOT = "example.test";
const ORIGIN = `https://${A.subdomain}.${ROOT}`;
const TOKEN = "C".repeat(43);

const ownerCtx = (): RequestContext => ({
  tenantId: A.id,
  userId: A.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: A.branches.map((b) => b.id),
});
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) });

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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

/** The quoted type names of the first `<alias>.message_type IN (...)` list matched by `re` in `src`. */
function typeList(src: string, re: RegExp): string[] {
  const m = re.exec(src);
  if (!m) throw new Error(`no type list matching ${re}`);
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
}
const LINK_LIST = /x\.message_type IN \(([^)]*)\)/;
// The render-values pattern depends on the layout `THEN [-- comment] SELECT pa.id INTO portal_account_id`
// of app_message_render_values (0139/0142). A reformat of that line breaks the match on purpose: the
// guard test then fails loudly instead of comparing an empty list.
const RENDER_LIST = /m\.message_type IN \(([^)]*)\) THEN(?:[ \t]*--[^\n]*)?\s+SELECT pa\.id INTO portal_account_id/;

/**
 * As the owner: a student of the seed portal account moves from one class to another (the data a class
 * change message is about), with the latest consent decision `consent`; then, as the system, the
 * worker's class_change message to the guardian who holds the seed portal account.
 */
async function classChangeMessage(tx: Tx, consent: "granted" | "withdrawn") {
  const studentId = portal.studentIds[0];
  const [{ b }] = await rows<{ b: string }>(tx, sql`select branch_id::text as b from student where id = ${studentId}`);
  // Two classes of the course at the student's branch; the student moves from the first to the second.
  const classes: string[] = [];
  for (const [i, label] of ["Cũ", "Mới"].entries()) {
    const [room] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${b}, ${`Phòng KT464 ${label}`}, 12) returning id::text`);
    const [c] = await rows<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${A.id}, ${b}, ${starters.id}, ${`KT464-${Date.now().toString(36)}-${i}`}, ${`Lớp Kiểm Thử 464 ${label} (Mẫu)`}, ${T1.id}, ${room.id}, ${d(10)}, 10, 'open')
          returning id::text`,
    );
    classes.push(c.id);
    if (i === 1) {
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id)
                           values (${A.id}, ${b}, ${c.id}, 1, (${d(21)}::date + time '11:00') at time zone 'UTC',
                                   (${d(21)}::date + time '12:30') at time zone 'UTC', ${room.id})`);
    }
  }
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
        values (${A.id}, ${b}, ${studentId}, ${starters.id}, ${d(-30)}, 24) returning id::text`,
  );
  const [old] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
        values (${A.id}, ${b}, ${classes[0]}, ${e.id}, ${studentId}, ${d(10)}, ${d(19)}) returning id::text`,
  );
  const [place] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, moved_from_id)
        values (${A.id}, ${b}, ${classes[1]}, ${e.id}, ${studentId}, ${d(20)}, ${old.id}) returning id::text`,
  );
  await tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, note)
                       values (${A.id}, ${studentId}, 'messages', ${consent}, 'staff', 'test-464', ${ownerCtx().userId},
                               ${consent === "withdrawn" ? "Ghi chú mẫu (FAKE)" : null})`);
  // The worker's copy to the guardian who holds the seed portal account.
  await as(tx, system());
  const [msg] = await rows<{ id: string }>(
    tx,
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
        values (${A.id}, ${b}, 'class_change', 'guardian', ${studentId}, ${portal.guardianId}, 'class_enrolment', ${place.id}) returning id::text`,
  );
  return msg.id;
}

/** True when TOKEN opens a portal link. The app role cannot read portal_link_token, so a minted link shows only by redeeming it. */
async function linkMinted(tx: Tx): Promise<boolean> {
  await as(tx, { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] });
  const [probe] = await rows<{ outcome: string }>(tx, sql`select outcome from app_portal_link_redeem(${hashPortalLinkToken(TOKEN)}, '198.51.100.65/32', 20, 15)`);
  return probe.outcome !== "not_found";
}

/** Runs the worker on the message with a fake Zalo channel; returns the outcome, the row and the texts sent. */
async function deliverClassChange(tx: Tx, messageId: string) {
  const ch = createFakeQueueChannel("zalo");
  const texts: string[] = [];
  const spy: QueueChannel = { ...ch, send: async (m) => (texts.push(m.text), ch.send(m)) };
  const deps: DeliverDeps = {
    channels: [spy],
    jobs: { sendDeliver: async () => {} } as unknown as JobSender,
    now: () => new Date(`${d(2)}T03:00:00Z`), // 10:00 local: outside quiet hours
    rootDomain: () => ROOT,
    generateToken: () => TOKEN,
    db: tx as unknown as Db,
  };
  const outcome = await deliverMessage({ tenantId: A.id, messageId }, deps);
  await as(tx, system());
  const [row] = await rows<{ status: string; rendered_text: string | null; attempts: number }>(tx, sql`select status, rendered_text, attempts from message where id = ${messageId}`);
  return { outcome, row, texts };
}

describe("message types with a signed portal link (#464)", () => {
  it("app_portal_link_create and the portal account read of render values accept exactly PORTAL_LINK_MESSAGE_TYPES", async () => {
    const src = await inRollback(system(), async (tx) => {
      const [x] = await rows<{ link: string; render: string }>(
        tx,
        sql`select (select prosrc from pg_proc where proname = 'app_portal_link_create' and pronamespace = 'public'::regnamespace) as link,
                   (select prosrc from pg_proc where proname = 'app_message_render_values' and pronamespace = 'public'::regnamespace) as render`,
      );
      return x;
    });
    const expected = [...PORTAL_LINK_MESSAGE_TYPES].sort();
    expect(expected).toContain("class_change");
    expect(typeList(src.link, LINK_LIST)).toEqual(expected);
    expect(typeList(src.render, RENDER_LIST)).toEqual(expected);
    // Every name is a real message type (a typo in a list would never match a row).
    for (const t of expected) expect(MESSAGE_TYPES).toContain(t);
  });
  it("a class change message gets a signed link from the worker that opens the portal schedule", async () => {
    const r = await inRollback(ownerCtx(), async (tx) => {
      const id = await classChangeMessage(tx, "granted");
      const [v] = await rows<{ portal_account_id: string | null }>(tx, sql`select portal_account_id::text from app_message_render_values(${id}::uuid)`);
      const sent = await deliverClassChange(tx, id);
      // Opening the link, as the visitor of the center.
      await as(tx, { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] });
      const [opened] = await rows<{ outcome: string; portal_account_id: string | null; target_path: string | null }>(
        tx,
        sql`select outcome, portal_account_id::text, target_path from app_portal_link_redeem(${hashPortalLinkToken(TOKEN)}, '198.51.100.64/32', 20, 15)`,
      );
      return { account: v.portal_account_id, ...sent, opened };
    });
    expect(r.account).toBe(portal.id);
    expect(r.outcome).toBe("sent");
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toContain(`${ORIGIN}/l/${TOKEN}`);
    expect(r.row.status).toBe("sent");
    expect(r.row.rendered_text).toBe(redactPortalLinkTokens(r.texts[0]));
    expect(r.row.rendered_text).not.toContain(TOKEN);
    expect(r.opened).toEqual({ outcome: "signed_in", portal_account_id: portal.id, target_path: "/portal/schedule" });
  });

  it("without consent the class change message is skipped_no_consent: nothing sent, no portal link created", async () => {
    const r = await inRollback(ownerCtx(), async (tx) => {
      const id = await classChangeMessage(tx, "withdrawn");
      return { ...(await deliverClassChange(tx, id)), minted: await linkMinted(tx) };
    });
    expect(r.outcome).toBe("skipped_no_consent");
    expect(r.row).toMatchObject({ status: "skipped_no_consent", attempts: 0, rendered_text: null });
    expect(r.texts).toHaveLength(0);
    expect(r.minted).toBe(false);
  });

  it("a guardian whose phone does not match the portal account gets the plain /portal address, no link", async () => {
    const r = await inRollback(ownerCtx(), async (tx) => {
      const id = await classChangeMessage(tx, "granted");
      // The guardian's number changed after the account was made: the account no longer proves who this is.
      await as(tx, ownerCtx());
      await tx.execute(sql`update guardian set phone = '0900000471' where id = ${portal.guardianId}`);
      await as(tx, system());
      const [v] = await rows<{ portal_account_id: string | null }>(tx, sql`select portal_account_id::text from app_message_render_values(${id}::uuid)`);
      return { account: v.portal_account_id, ...(await deliverClassChange(tx, id)), minted: await linkMinted(tx) };
    });
    expect(r.account).toBeNull();
    expect(r.outcome).toBe("sent");
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toContain(`${ORIGIN}/portal`);
    expect(r.texts[0]).not.toContain("/l/");
    expect(r.minted).toBe(false);
  });
});

describe("rollback of 0142 (drizzle/down/0142_portal_link_class_change.sql)", () => {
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
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  /** The body between `AS $$` and `$$;` of `CREATE [OR REPLACE] FUNCTION name(` in a migration file. */
  const body = (file: string, name: string) => {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const at = text.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name}\\(`));
    const start = text.indexOf("$$", at) + 2;
    return text.slice(start, text.indexOf("$$;", start));
  };
  type State = { src: string; definer: boolean; config: string[]; owner: string; grant: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> => {
    const [x] = await tx<State[]>`
      select p.prosrc as src, p.prosecdef as definer, p.proconfig as config, pg_get_userbyid(p.proowner) as owner,
             has_function_privilege('iem_app', p.oid, 'EXECUTE') as grant
        from pg_proc p where p.proname = 'app_portal_link_create' and p.pronamespace = 'public'::regnamespace`;
    return x;
  };

  it("restores 0139's body verbatim (owner, definer, search_path and grant unchanged), and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0142);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0142);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    const previous = body("0139_renewal_reminders.sql", "app_portal_link_create");
    expect(out.before.src).toBe(body("0142_portal_link_class_change.sql", "app_portal_link_create"));
    // 0139's body plus the line marked `-- 0142`, nothing else.
    const strip = (src: string) => src.replaceAll(/^.*-- 0142\n/gm, "");
    expect(strip(previous)).toBe(previous);
    expect(strip(out.before.src)).toBe(previous);
    expect(out.before.src).toContain("'class_change', -- 0142");
    expect(out.down).toEqual({ ...out.before, src: previous });
    expect(out.before).toMatchObject({ definer: true, grant: true });
    expect(body("down/0142_portal_link_class_change.sql", "app_portal_link_create")).toBe(previous);
    expect(out.up).toEqual(out.before);
  });

  it("is chained: 0143 rolled back first and re-applied last; ROLLBACK_0140 runs it first, REAPPLY_0140 re-applies it last, and older chains reach it once", () => {
    // 0143 (#130, idx 111) is newer: ROLLBACK_0142 runs it first and REAPPLY_0142 re-applies it last.
    expect(ROLLBACK_0142).toBe(`${ROLLBACK_0143}\n${DOWN_0142}`);
    expect(REAPPLY_0142).toBe(`${UP_0142}\n${REAPPLY_0143}`);
    expect(ROLLBACK_0140).toBe(`${ROLLBACK_0142}\n${DOWN_0140}`);
    expect(REAPPLY_0140).toBe(`${UP_0140}\n${REAPPLY_0142}`);
    for (const chain of [ROLLBACK_0140, ROLLBACK_0139]) {
      expect(chain.split(DOWN_0142).length).toBe(2);
      expect(chain.indexOf(DOWN_0142)).toBeLessThan(chain.indexOf(DOWN_0140));
    }
    expect(ROLLBACK_0139.indexOf(DOWN_0140)).toBeLessThan(ROLLBACK_0139.indexOf(DOWN_0139));
    for (const chain of [REAPPLY_0140, REAPPLY_0139]) {
      expect(chain.split(UP_0142).length).toBe(2);
      expect(chain.indexOf(UP_0142)).toBeGreaterThan(chain.indexOf(UP_0140));
    }
    expect(REAPPLY_0139.indexOf(UP_0139)).toBeLessThan(REAPPLY_0139.indexOf(UP_0140));
  });
});
