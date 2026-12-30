// Message templates, sending modes and the approval queue (issue #130) through the services, against
// the database as the APP role: the role matrix (403 before any query) kept equal to the policies
// (message_templates, message_approval in src/lib/permissions/map.ts), the template save (new
// revision, old one off, stale, no-op, every refusal, Zalo id rules), reset, the mode and switch (version,
// stale, audit with old and new mode, shared with the "Nhắc học phí" switch), the queue (branch scope, no
// text) and approve and discard (one UPDATE, audit per row, a job per approval). Every case runs in
// one transaction that is rolled back; the services run inside it (`deps.tx`).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { MESSAGE_TYPES, STAFF_ROLES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { approveMessages, discardMessages, listWaitingMessages } from "@/features/message-approval/service";
import { getMessageTypeSettings, listMessageTypeSettings, listTemplateRevisions, resetMessageTemplate, saveMessageSetting, saveMessageTemplate } from "@/features/message-templates/service";
import { getMessage } from "@/features/message-log/service";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { offeredMessageTypes } from "@/lib/messaging/absence-messages-flag";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { can, isForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { setTuitionReminders } from "@/lib/settings/tuition-reminders";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const [B1, B2] = A.branches.map((b) => b.id);

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): PermissionContext & RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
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
type As = (c: RequestContext) => Promise<void>;
async function scenario<T>(fn: (tx: Tx, as: As) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** The Postgres error code of a statement run in a savepoint, or the number of rows it touched. */
async function attempt(tx: Tx, query: ReturnType<typeof sql>): Promise<string | number> {
  try {
    let n = 0;
    await tx.transaction(async (sp) => {
      n = ((await sp.execute(query)) as unknown as unknown[]).length;
    });
    return n;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    return String(c.code);
  }
}

function recordingJobs(): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  return {
    sent,
    async sendDeliver(_tx, payload) {
      sent.push(payload);
    },
  };
}

async function expectForbidden(fn: () => Promise<unknown>) {
  let error: unknown = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  expect(isForbiddenError(error), String(error)).toBe(true);
}

/** As the system actor: a consent request moved to `waiting_approval`, with a stored text. */
async function waitingMessage(tx: Tx, as: As, branchId: string, skip = 0): Promise<string> {
  await as(staff("owner"));
  const [p] = await rows<{ student_id: string; guardian_id: string }>(
    tx,
    sql`select s.id as student_id, sg.guardian_id from student s join student_guardian sg on sg.student_id = s.id
         where s.branch_id = ${branchId}
           and not exists (select 1 from message m where m.student_id = s.id and m.message_type = 'consent_request')
         order by s.id, sg.guardian_id offset ${skip} limit 1`,
  );
  expect(p, "a seeded student with a linked guardian").toBeTruthy();
  await as(system());
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
        values (${A.id}, ${branchId}, 'consent_request', 'guardian', ${p.student_id}, ${p.guardian_id}, 'student', ${p.student_id})
        returning id`,
  );
  await tx.execute(sql`update message set status = 'waiting_approval', rendered_text = 'Văn bản mẫu (giả)' where id = ${m.id}`);
  return m.id;
}

const audit = (tx: Tx, action: string, entityId?: string) =>
  rows<{ data: Record<string, unknown>; entity_id: string; branch_id: string | null; actor_user_id: string | null }>(
    tx,
    sql`select data, entity_id, branch_id, actor_user_id from audit_log
         where action = ${action} ${entityId ? sql`and entity_id = ${entityId}` : sql``} order by occurred_at, id`,
  );

const ZALO_NEW = "Xin chào {loi_chao}, {ten_hoc_vien} vắng mặt lúc {gio} ngày {ngay} tại lớp {ten_lop}.";

describe("who may use Settings → Messages and the approval queue (AC5)", () => {
  it("only the owner reaches the template and setting functions (403 before any query for everyone else)", async () => {
    await scenario(async (tx, as) => {
      for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        const c = staff(role);
        await expectForbidden(() => listMessageTypeSettings(c, { tx }));
        await expectForbidden(() => getMessageTypeSettings(c, "absent_notice", { tx }));
        await expectForbidden(() => listTemplateRevisions(c, "absent_notice", { tx }));
        await expectForbidden(() => saveMessageTemplate({ tx }, c, { type: "absent_notice", channel: "sms", body: "x", expectedRevision: null }));
        await expectForbidden(() => resetMessageTemplate({ tx }, c, { type: "absent_notice", channel: "sms", expectedRevision: 1 }));
        await expectForbidden(() => saveMessageSetting({ tx }, c, { type: "absent_notice", sendingMode: "automatic", enabled: true, expectedVersion: null }));
      }
      await as(staff("owner"));
      expect((await listMessageTypeSettings(staff("owner"), { tx })).length).toBeGreaterThan(0);
    });
  });

  it("the queue and decisions: owner and branch manager; accountant, HR, sales and teacher get a 403", async () => {
    await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        const c = staff(role);
        await expectForbidden(() => listWaitingMessages(c, {}, { tx }));
        await expectForbidden(() => approveMessages({ tx, jobs: recordingJobs() }, c, { ids: [id] }));
        await expectForbidden(() => discardMessages({ tx }, c, { ids: [id] }));
      }
      for (const role of ["owner", "branch_manager"] as const) {
        await as(staff(role));
        const page = await listWaitingMessages(staff(role), {}, { tx });
        expect(page.rows.some((r) => r.id === id), role).toBe(true);
      }
    });
  });

  it("the permission map and the policies agree for all six roles: template and setting writes, and approving", async () => {
    for (const role of STAFF_ROLES) {
      const r = await scenario(async (tx, as) => {
        const id = await waitingMessage(tx, as, B1);
        const c = staff(role);
        await as(c);
        const by = userOf(role).id;
        const template = await attempt(
          tx,
          sql`insert into message_template (tenant_id, message_type, channel, revision, body, parameters, created_by)
              values (${A.id}, 'makeup_reminder', 'sms', 1, 'Mẫu thử', '{}', ${by}) returning id`,
        );
        const setting = await attempt(
          tx,
          sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
              values (${A.id}, 'makeup_reminder', 'automatic', true, ${by})
              on conflict (tenant_id, message_type) do update set enabled = true returning message_type`,
        );
        const approved = await attempt(
          tx,
          sql`update message set status = 'queued', send_after = greatest(send_after, now()), approval_decision = 'approved',
                     approval_decided_by = ${by}, approval_decided_at = now()
               where id = ${id} and status = 'waiting_approval' returning id`,
        );
        return {
          template: { map: can(c, "write", "message_templates"), db: template === 1 },
          setting: { map: can(c, "write", "message_templates"), db: setting === 1 },
          approve: { map: can(c, "write", "message_approval", B1), db: approved === 1 },
          readMap: { map: can(c, "read", "message_templates"), db: can(c, "write", "message_templates") },
        };
      });
      for (const [key, v] of Object.entries(r)) expect(v.db, `${role}.${key}`).toBe(v.map);
    }
    // the stated matrix itself
    expect(STAFF_ROLES.filter((r) => can(staff(r), "write", "message_templates"))).toEqual(["owner"]);
    expect(STAFF_ROLES.filter((r) => can(staff(r), "write", "message_approval", B1))).toEqual(["owner", "branch_manager"]);
    expect(can(staff("branch_manager"), "write", "message_approval", B2)).toBe(false);
  });
});

describe("listing the types (AC1)", () => {
  it("lists every type in catalog order with defaults, the built-in texts, previews and lengths", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const list = await listMessageTypeSettings(staff("owner"), { tx });
      // Not offered: a type without text yet (the Zalo invitation, #137), and the absence question while
      // FEATURE_ABSENCE_MESSAGES is off, as here (#136).
      expect(list.map((t) => t.type).sort()).toEqual(offeredMessageTypes(MESSAGE_TYPES, false, false).sort());
      expect(list.map((t) => t.type)).not.toContain("weekly_owner_summary");
      const makeup = list.find((t) => t.type === "makeup_reminder")!;
      expect(makeup).toMatchObject({ sendingMode: "automatic", enabled: true, version: null });
      expect(makeup.zalo).toMatchObject({ source: "builtin", overrideRevision: null });
      expect(makeup.zalo.body).toContain("{ten_hoc_vien}");
      expect(makeup.zalo.preview).toContain("Lê Thu Hà (Mẫu)");
      expect(makeup.zalo.preview).not.toContain("{");
      expect(makeup.sms!.length).toMatchObject({ unit: "sms_segments", limit: 4, over: false });
      expect(makeup.zalo.length).toMatchObject({ unit: "zns_chars", limit: 400, over: false });
      expect(makeup.params).toContain("ten_lop");
      // the seed gives the center one edited SMS text: it is listed as the center's own
      const absent = list.find((t) => t.type === "absent_notice")!;
      expect(absent.sms).toMatchObject({ source: "override", overrideRevision: 1 });
      expect(absent.zalo.source).toBe("builtin");
      for (const t of list) {
        expect(t.zalo.body, t.type).not.toBe("");
        expect(t.sms!.body, t.type).not.toBe("");
      }
    });
  });
});

describe("saving a template (AC2)", () => {
  it("creates revision 1 from the built-in, then revision 2 with revision 1 switched off; a stale save is refused", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      const first = await saveMessageTemplate({ tx }, owner, { type: "makeup_reminder", channel: "sms", body: "  Mẫu một {ten_hoc_vien}  ", expectedRevision: null });
      expect(first).toEqual({ ok: true, data: { changed: true, revision: 1 } });
      const second = await saveMessageTemplate({ tx }, owner, { type: "makeup_reminder", channel: "sms", body: "Mẫu hai {ten_hoc_vien}", expectedRevision: 1 });
      expect(second).toEqual({ ok: true, data: { changed: true, revision: 2 } });
      const stale = await saveMessageTemplate({ tx }, owner, { type: "makeup_reminder", channel: "sms", body: "Mẫu ba", expectedRevision: 1 });
      expect(stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const staleBuiltin = await saveMessageTemplate({ tx }, owner, { type: "makeup_reminder", channel: "sms", body: "Mẫu ba", expectedRevision: null });
      expect(staleBuiltin).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const history = await listTemplateRevisions(owner, "makeup_reminder", { tx });
      expect(history.map((h) => [h.revision, h.active, h.channel])).toEqual([
        [2, true, "sms"],
        [1, false, "sms"],
      ]);
      expect(history[1].body).toBe("Mẫu một {ten_hoc_vien}");
      const [row] = await rows<{ parameters: string[]; created_by: string }>(tx, sql`select parameters, created_by from message_template where revision = 2 and message_type = 'makeup_reminder'`);
      expect(row).toEqual({ parameters: ["ten_hoc_vien"], created_by: owner.userId });
      const list = await getMessageTypeSettings(owner, "makeup_reminder", { tx });
      expect(list!.sms).toMatchObject({ source: "override", overrideRevision: 2, body: "Mẫu hai {ten_hoc_vien}" });
      expect(list!.zalo.source).toBe("builtin");
      // audit: ids and flags, never the text
      const entries = await audit(tx, "message_template.saved");
      expect(entries.map((e) => e.data)).toEqual([
        { type: "makeup_reminder", channel: "sms", revision: 1, wordingChanged: true, providerTemplateChanged: false },
        { type: "makeup_reminder", channel: "sms", revision: 2, wordingChanged: true, providerTemplateChanged: false },
      ]);
      expect(JSON.stringify(entries)).not.toContain("Mẫu hai");
    });
  });

  it("revision numbers continue after a reset (max + 1 of every override, active or not)", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      await saveMessageTemplate({ tx }, owner, { type: "homework_reminder", channel: "sms", body: "Một", expectedRevision: null });
      const reset = await resetMessageTemplate({ tx }, owner, { type: "homework_reminder", channel: "sms", expectedRevision: 1 });
      expect(reset).toEqual({ ok: true, data: { revision: 1 } });
      expect((await getMessageTypeSettings(owner, "homework_reminder", { tx }))!.sms!.source).toBe("builtin");
      const again = await saveMessageTemplate({ tx }, owner, { type: "homework_reminder", channel: "sms", body: "Hai", expectedRevision: null });
      expect(again).toEqual({ ok: true, data: { changed: true, revision: 2 } });
      const staleReset = await resetMessageTemplate({ tx }, owner, { type: "homework_reminder", channel: "sms", expectedRevision: 1 });
      expect(staleReset).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const nothing = await resetMessageTemplate({ tx }, owner, { type: "makeup_reminder", channel: "sms", expectedRevision: 1 });
      expect(nothing).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const resets = await audit(tx, "message_template.reset");
      expect(resets.map((e) => e.data)).toEqual([{ type: "homework_reminder", channel: "sms", revision: 1 }]);
    });
  });

  it("saving the same text again changes nothing and writes no audit entry", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      const list = await listMessageTypeSettings(owner, { tx });
      const t = list.find((x) => x.type === "makeup_reminder")!;
      const same = await saveMessageTemplate({ tx }, owner, { type: "makeup_reminder", channel: "sms", body: t.sms!.body, expectedRevision: null });
      expect(same).toEqual({ ok: true, data: { changed: false, revision: null } });
      expect(await audit(tx, "message_template.saved")).toHaveLength(0);
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message_template where message_type = 'makeup_reminder'`);
      expect(n.n).toBe(0);
    });
  });

  it("refuses an unknown parameter (naming it), a stray brace, a text over the limit, a link in an SMS, an empty text", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      const save = (channel: "zalo" | "sms", body: string, type = "makeup_reminder") =>
        saveMessageTemplate({ tx }, owner, { type, channel, body, expectedRevision: null });
      const unknown = await save("sms", "Xin chào {ten_con_ma} và {so_tien} và {ten_hoc_vien}");
      expect(unknown).toMatchObject({ ok: false, error: { code: "template.unknown_param", fields: { body: "template.unknown_param" }, meta: { names: "{ten_con_ma}, {so_tien}" } } });
      expect(await save("sms", "Xin chào {ten_hoc_vien")).toMatchObject({ ok: false, error: { code: "template.stray_brace" } });
      expect(await save("sms", "Xin chào {Ten_hoc_vien}")).toMatchObject({ ok: false, error: { code: "template.stray_brace" } });
      expect(await save("sms", "Xem {lien_ket}", "lesson_report_ready")).toMatchObject({ ok: false, error: { code: "template.link_in_sms" } });
      // at maximum parameter length: 4 names of 30 characters and more text than 4 segments
      expect(await save("sms", "{ten_hoc_vien} {ten_lop} {ten_trung_tam} " + "a".repeat(200))).toMatchObject({ ok: false, error: { code: "template.too_long" } });
      expect(await save("zalo", "a".repeat(401))).toMatchObject({ ok: false, error: { code: "template.too_long" } });
      expect(await save("zalo", "a".repeat(400))).toMatchObject({ ok: true });
      expect(await save("sms", "   ")).toMatchObject({ ok: false, error: { code: "validation.required" } });
      expect(await save("sms", "a".repeat(2001))).toMatchObject({ ok: false, error: { code: "validation.too_long" } });
      expect(await save("sms", "Xin chào", "weekly_owner_summary")).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message_template where message_type = 'makeup_reminder' and channel = 'sms'`);
      expect(n.n).toBe(0);
    });
  });

  it("refuses the invitation to follow on Zalo without {lien_ket_zalo}: nothing is stored; with it the text is saved (#137)", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const save = (body: string) => saveMessageTemplate({ tx }, staff("owner"), { type: "zalo_follow_invite", channel: "zalo", body, expectedRevision: null });
      expect(await save("Mời Phụ huynh theo dõi Zalo của {ten_trung_tam}")).toMatchObject({
        ok: false,
        error: { code: "template.missing_param", fields: { body: "template.missing_param" }, meta: { names: "{lien_ket_zalo}" } },
      });
      const stored = () => rows<{ parameters: string[] }>(tx, sql`select parameters from message_template where message_type = 'zalo_follow_invite'`);
      expect(await stored()).toEqual([]);
      expect(await save("Mời Phụ huynh theo dõi Zalo.\nLiên kết Zalo: {lien_ket_zalo}")).toMatchObject({ ok: true, data: { changed: true, revision: 1 } });
      expect(await stored()).toEqual([{ parameters: ["lien_ket_zalo"] }]);
    });
  });

  it("the Zalo template id: set by the owner, cleared when the text changes unless a new one comes with it, SMS has none", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      const key = { type: "absent_notice", channel: "zalo" } as const;
      const r1 = await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW, zaloTemplateId: " zns_123-A ", expectedRevision: null });
      expect(r1).toMatchObject({ ok: true, data: { revision: 1 } });
      const read = async () => (await getMessageTypeSettings(owner, "absent_notice", { tx }))!.zalo;
      expect(await read()).toMatchObject({ zaloTemplateId: "zns_123-A", overrideRevision: 1 });
      // same text, id omitted: kept (no change at all)
      expect(await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW, expectedRevision: 1 })).toEqual({ ok: true, data: { changed: false, revision: 1 } });
      // new text, the old id sent back as the editor does: cleared (the id belongs to the old text)
      const r2 = await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW + " Cảm ơn.", zaloTemplateId: "zns_123-A", expectedRevision: 1 });
      expect(r2).toMatchObject({ ok: true, data: { revision: 2 } });
      expect(await read()).toMatchObject({ zaloTemplateId: null, overrideRevision: 2 });
      // new text and a new id together: kept
      const r3 = await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW + " Cảm ơn nhiều.", zaloTemplateId: "zns_999", expectedRevision: 2 });
      expect(r3).toMatchObject({ ok: true, data: { revision: 3 } });
      expect(await read()).toMatchObject({ zaloTemplateId: "zns_999" });
      // the id alone is a new revision (providerTemplateChanged), and can be removed
      const r4 = await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW + " Cảm ơn nhiều.", zaloTemplateId: null, expectedRevision: 3 });
      expect(r4).toMatchObject({ ok: true, data: { revision: 4 } });
      expect(await read()).toMatchObject({ zaloTemplateId: null });
      expect((await audit(tx, "message_template.saved")).map((e) => [e.data.wordingChanged, e.data.providerTemplateChanged])).toEqual([
        [true, true],
        [true, true],
        [true, true],
        [false, true],
      ]);
      // bad ids and SMS with an id
      expect(await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW + " X", zaloTemplateId: "có dấu", expectedRevision: 4 })).toMatchObject({ ok: false, error: { code: "template.invalid_zalo_id" } });
      expect(await saveMessageTemplate({ tx }, owner, { ...key, body: ZALO_NEW + " X", zaloTemplateId: "a".repeat(65), expectedRevision: 4 })).toMatchObject({ ok: false, error: { code: "template.invalid_zalo_id" } });
      expect(await saveMessageTemplate({ tx }, owner, { type: "absent_notice", channel: "sms", body: "Xin chào", zaloTemplateId: "zns_1", expectedRevision: null })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("a center's override is read by another center? never: B's owner sees the built-in text", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      await saveMessageTemplate({ tx }, staff("owner"), { type: "makeup_reminder", channel: "sms", body: "Chỉ của trung tâm A", expectedRevision: null });
      await as(staff("owner", B));
      const other = await getMessageTypeSettings(staff("owner", B), "makeup_reminder", { tx });
      expect(other!.sms).toMatchObject({ source: "builtin", overrideRevision: null });
      expect(other!.sms!.body).not.toContain("Chỉ của trung tâm A");
    });
  });
});

describe("sending mode and switch (AC3)", () => {
  it("creates the row at version 1, then version + 1 on each change, with old and new mode in the audit entry", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      const key = { type: "absent_notice" } as const;
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "automatic", enabled: true, expectedVersion: null })).toEqual({ ok: true, data: { changed: false, version: null } });
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "staff_approval", enabled: true, expectedVersion: null })).toEqual({ ok: true, data: { changed: true, version: 1 } });
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "staff_approval", enabled: false, expectedVersion: 1 })).toEqual({ ok: true, data: { changed: true, version: 2 } });
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "staff_approval", enabled: false, expectedVersion: 2 })).toEqual({ ok: true, data: { changed: false, version: 2 } });
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "automatic", enabled: true, expectedVersion: 1 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "automatic", enabled: true, expectedVersion: null })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const listed = (await listMessageTypeSettings(owner, { tx })).find((t) => t.type === "absent_notice")!;
      expect(listed).toMatchObject({ sendingMode: "staff_approval", enabled: false, version: 2 });
      const entries = await audit(tx, "message_setting.changed");
      expect(entries.map((e) => e.data)).toEqual([
        { type: "absent_notice", oldEnabled: true, newEnabled: true, oldMode: "automatic", newMode: "staff_approval" },
        { type: "absent_notice", oldEnabled: true, newEnabled: false, oldMode: "staff_approval", newMode: "staff_approval" },
      ]);
      // The question about an absence is never held for approval (0191, #678).
      expect(await saveMessageSetting({ tx }, owner, { type: "absence_follow_up", sendingMode: "staff_approval", enabled: true, expectedVersion: null })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await saveMessageSetting({ tx }, owner, { type: "nope", sendingMode: "automatic", enabled: true, expectedVersion: null })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await saveMessageSetting({ tx }, owner, { ...key, sendingMode: "sometimes", enabled: true, expectedVersion: 2 })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("shares its rows with the 'Nhắc học phí' switch: the switch never touches the mode, and a stale editor is refused", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      await saveMessageSetting({ tx }, owner, { type: "payment_reminder", sendingMode: "staff_approval", enabled: true, expectedVersion: null });
      const off = await setTuitionReminders({ tx }, owner, { enabled: false });
      expect(off).toMatchObject({ ok: true, data: { enabled: false, changed: 2 } });
      const listed = await listMessageTypeSettings(owner, { tx });
      expect(listed.find((t) => t.type === "payment_reminder")).toMatchObject({ sendingMode: "staff_approval", enabled: false, version: 2 });
      expect(listed.find((t) => t.type === "overdue_reminder")).toMatchObject({ sendingMode: "automatic", enabled: false, version: 1 });
      const stale = await saveMessageSetting({ tx }, owner, { type: "payment_reminder", sendingMode: "automatic", enabled: true, expectedVersion: 1 });
      expect(stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const fresh = await saveMessageSetting({ tx }, owner, { type: "payment_reminder", sendingMode: "automatic", enabled: true, expectedVersion: 2 });
      expect(fresh).toEqual({ ok: true, data: { changed: true, version: 3 } });
    });
  });
});

describe("the approval queue and decisions (AC4)", () => {
  it("lists a branch manager's own branches only, oldest first, without any text; the owner can filter by branch", async () => {
    await scenario(async (tx, as) => {
      const a = await waitingMessage(tx, as, B1);
      const b = await waitingMessage(tx, as, B1, 1);
      const c = await waitingMessage(tx, as, B2);
      await as(staff("branch_manager"));
      const bm = await listWaitingMessages(staff("branch_manager"), {}, { tx });
      const ids = bm.rows.map((r) => r.id);
      expect(ids).toContain(a);
      expect(ids).toContain(b);
      expect(ids).not.toContain(c);
      // oldest first, ties (one transaction has one clock) by id
      const keys = bm.rows.map((r) => `${r.createdAt.toISOString()}|${r.id}`);
      expect(keys).toEqual([...keys].sort());
      for (const r of bm.rows) {
        expect(Object.keys(r).sort()).toEqual(["branchId", "branchName", "createdAt", "id", "messageType", "recipientKind", "requestedByName", "sendAfter", "studentId", "studentName"]);
        expect(JSON.stringify(r)).not.toContain("Văn bản mẫu");
      }
      // a branch outside the manager's: 403, not an empty page
      await expectForbidden(() => listWaitingMessages(staff("branch_manager"), { branchId: B2 }, { tx }));
      await as(staff("owner"));
      const owner = await listWaitingMessages(staff("owner"), { branchId: B2 }, { tx });
      expect(owner.rows.map((r) => r.id)).toContain(c);
      expect(owner.rows.map((r) => r.id)).not.toContain(a);
      // keyset: a page of one
      const p1 = await listWaitingMessages(staff("owner"), {}, { tx }, 1);
      expect(p1.rows).toHaveLength(1);
      expect(p1.nextCursor).not.toBeNull();
      const p2 = await listWaitingMessages(staff("owner"), { cursor: p1.nextCursor }, { tx }, 1);
      expect(p2.rows[0].id).not.toBe(p1.rows[0].id);
    });
  });

  it("approves several: queued, decided by the caller, one job and one audit entry each (bulk), skipped counted", async () => {
    await scenario(async (tx, as) => {
      const a = await waitingMessage(tx, as, B1);
      const b = await waitingMessage(tx, as, B1, 1);
      const other = await waitingMessage(tx, as, B2);
      await as(staff("branch_manager"));
      const jobs = recordingJobs();
      const r = await approveMessages({ tx, jobs }, staff("branch_manager"), { ids: [a, b, other, a] });
      // the manager's other-branch message is not theirs: skipped, still waiting
      expect(r).toEqual({ ok: true, data: { done: 2, skipped: 1 } });
      expect(jobs.sent.map((j) => j.messageId).sort()).toEqual([a, b].sort());
      const entries = await audit(tx, "message.approved");
      expect(entries.map((e) => e.entity_id).sort()).toEqual([a, b].sort());
      for (const e of entries) {
        expect(e).toMatchObject({ data: { bulk: true }, branch_id: B1, actor_user_id: userOf("branch_manager").id });
        expect(JSON.stringify(e.data)).not.toContain("consent");
      }
      await as(system());
      const rowsNow = await rows<{ id: string; status: string; approval_decision: string | null; approval_decided_by: string | null }>(
        tx,
        sql`select id, status, approval_decision, approval_decided_by from message where id in (${a}, ${b}, ${other})`,
      );
      expect(rowsNow.find((x) => x.id === a)).toMatchObject({ status: "queued", approval_decision: "approved", approval_decided_by: userOf("branch_manager").id });
      expect(rowsNow.find((x) => x.id === other)).toMatchObject({ status: "waiting_approval", approval_decision: null });
      // a second approval of the same rows matches nothing
      await as(staff("branch_manager"));
      const again = await approveMessages({ tx, jobs }, staff("branch_manager"), { ids: [a, b] });
      expect(again).toEqual({ ok: true, data: { done: 0, skipped: 2 } });
      expect(jobs.sent).toHaveLength(2);
    });
  });

  it("discards one: cancelled for good, audited as not bulk, no job; it shows as discarded in the message detail with who decided", async () => {
    await scenario(async (tx, as) => {
      const a = await waitingMessage(tx, as, B1);
      await as(staff("owner"));
      const r = await discardMessages({ tx }, staff("owner"), { ids: [a] });
      expect(r).toEqual({ ok: true, data: { done: 1, skipped: 0 } });
      expect((await audit(tx, "message.discarded", a))[0]).toMatchObject({ data: { bulk: false }, branch_id: B1 });
      const approveLater = await approveMessages({ tx, jobs: recordingJobs() }, staff("owner"), { ids: [a] });
      expect(approveLater).toEqual({ ok: true, data: { done: 0, skipped: 1 } });
      const detail = await getMessage(staff("owner"), a, "log", { tx });
      expect(detail).toMatchObject({ status: "cancelled", approvalDecision: "discarded", approvalDecidedByName: expect.any(String), canDecide: false });
      expect(detail!.approvalDecidedAt).toBeInstanceOf(Date);
    });
  });

  it("the detail of a waiting message shows its text to a decider; a branch manager of another branch does not find it", async () => {
    await scenario(async (tx, as) => {
      const a = await waitingMessage(tx, as, B1);
      await as(staff("branch_manager"));
      const detail = await getMessage(staff("branch_manager"), a, "log", { tx });
      expect(detail).toMatchObject({ status: "waiting_approval", renderedText: "Văn bản mẫu (giả)", canDecide: true, approvalDecision: null });
      const b2 = await waitingMessage(tx, as, B2);
      await as(staff("branch_manager"));
      expect(await getMessage(staff("branch_manager"), b2, "log", { tx })).toBeNull();
    });
  });

  it("refuses an empty list, more than 200 ids, and anything that is not an id", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = staff("owner");
      const id = "00000000-0000-4000-8000-000000000001";
      expect(await approveMessages({ tx, jobs: recordingJobs() }, owner, { ids: [] })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await approveMessages({ tx, jobs: recordingJobs() }, owner, { ids: ["x"] })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
      expect(await discardMessages({ tx }, owner, { ids: many })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await discardMessages({ tx }, owner, { ids: many.slice(0, 200) })).toEqual({ ok: true, data: { done: 0, skipped: 200 } });
      expect(await discardMessages({ tx }, owner, { ids: [id], all: true })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });
});
