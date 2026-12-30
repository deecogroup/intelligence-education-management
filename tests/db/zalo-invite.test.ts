// The invitation to follow the center on Zalo (issue #137, ADR 0029 §7) against the database as the APP role: the
// job `zalo.invites` (src/jobs/zalo-invites.ts) and the pickup in deliver.ts. Fake channels only; every case is
// rolled back.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { setRequestContext } from "@/db/tenant";
import { approveMessages } from "@/features/message-approval/service";
import { connectZaloCenter } from "@/lib/messaging/credentials/connect";
import { createCredentialCipher } from "@/lib/messaging/credentials/cipher";
import { createCredentialStore } from "@/lib/messaging/credentials/store";
import { saveMessageSetting } from "@/features/message-templates/service";
import { createFakeQueueChannel, type QueueChannel, type QueueChannelMessage, type QueueChannelResult } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { createInviteLinkCode, redeemLinkCode } from "@/lib/messaging/zalo-link/links";
import type { PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { fileZaloInvites } from "../../src/jobs/zalo-invites";

// The real function, with a way to make the parent's number change between the read and the code: the first
// `stale` calls pass another number, so the database itself raises the serialization failure.
const race = vi.hoisted(() => ({ stale: 0, calls: 0 }));
vi.mock("@/lib/messaging/zalo-link/links", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messaging/zalo-link/links")>();
  return {
    ...actual,
    createInviteLinkCode: (tx: Parameters<typeof actual.createInviteLinkCode>[0], input: { messageId: string; phone: string }) => {
      race.calls += 1;
      if (race.stale > 0) {
        race.stale -= 1;
        return actual.createInviteLinkCode(tx, { ...input, phone: "0000000000" });
      }
      return actual.createInviteLinkCode(tx, input);
    },
  };
});

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) };
const owner: PermissionContext & RequestContext = {
  tenantId: A.id,
  userId: A.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: A.branches.map((b) => b.id),
};

let app: { db: Db; close: () => Promise<void> };
let other: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  other = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await other?.close();
});

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
async function scenario(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<void>): Promise<void> {
  Object.assign(race, { stale: 0, calls: 0 });
  await app.db
    .transaction(async (tx) => {
      await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

type Family = { studentId: string; guardianId: string; phone: string };
/** A new child with one parent and recorded consent to messages. */
async function family(tx: Tx, as: (c: RequestContext) => Promise<void>): Promise<Family> {
  await as(owner);
  const f = { studentId: randomUUID(), guardianId: randomUUID(), phone: `0000${randomInt(100_000, 999_999)}` };
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, message_recipient)
    values (${f.studentId}, ${A.id}, ${B1}, ${`T137-${f.studentId.slice(0, 8)}`}, 'enrolled', 'Học viên mẫu (FAKE)', 'parent')`);
  await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${f.guardianId}, ${A.id}, 'Phụ huynh mẫu (FAKE)', ${f.phone})`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${f.studentId}, ${f.guardianId}, 'mother')`);
  await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
    values (${A.id}, ${f.studentId}, ${f.guardianId}, 'messages', 'granted', 'staff', 'mau-1', ${owner.userId})`);
  return f;
}

function recordingJobs(): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  return { sent, async sendDeliver(_tx, payload) { sent.push(payload); } };
}
/** A channel that records what it was given. `name` "zalo" plays the real channel to the job. */
function recording(route: "zalo" | "sms", name: "fake" | "zalo" = "fake", answer?: QueueChannelResult): QueueChannel & { got: QueueChannelMessage[] } {
  const got: QueueChannelMessage[] = [];
  return {
    name,
    route,
    got,
    async send(m) {
      got.push(m);
      return answer ?? { ok: true, providerMessageId: `fake-${route}-${got.length}`, costVnd: 0 };
    },
  };
}

const DAY = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const MORNING = new Date(`${DAY}T03:00:00Z`);
const deps = (tx: Tx, channels: QueueChannel[], over: Partial<DeliverDeps> = {}): DeliverDeps => ({
  channels,
  jobs: recordingJobs(),
  now: () => MORNING,
  rootDomain: () => "example.test",
  zaloLinking: () => true,
  db: tx as unknown as Db,
  ...over,
});

type Row = { id: string; guardian_id: string; student_id: string; related_id: string; requested_by: string | null; status: string; channel: string | null; rendered_text: string | null; last_error_code: string | null };
const invitesOf = async (tx: Tx, as: (c: RequestContext) => Promise<void>, f: Family) => {
  await as(system);
  return rows<Row>(tx, sql`select id, guardian_id, student_id, related_id, requested_by, status, channel, rendered_text, last_error_code
    from message where message_type = 'zalo_follow_invite' and guardian_id = ${f.guardianId}`);
};
async function file(tx: Tx, as: (c: RequestContext) => Promise<void>, channels: QueueChannel[] = [createFakeQueueChannel("zalo")]) {
  await as(system);
  return fileZaloInvites(tx, system, { channels, jobs: recordingJobs() });
}
const send = (tx: Tx, id: string, d: DeliverDeps) => deliverMessage({ tenantId: A.id, messageId: id }, d);
/** A filed invitation of a new family. */
async function filed(tx: Tx, as: (c: RequestContext) => Promise<void>) {
  const f = await family(tx, as);
  await file(tx, as);
  const [m] = await invitesOf(tx, as, f);
  return { f, id: m.id };
}
const storedOnly = async (tx: Tx, as: (c: RequestContext) => Promise<void>, f: Family) => (await invitesOf(tx, as, f))[0];

describe("the job zalo.invites", () => {
  it("files one invitation per parent who is due, for the child, with no requesting user, and only once", () =>
    scenario(async (tx, as) => {
      const [f, g] = [await family(tx, as), await family(tx, as)];
      const first = await file(tx, as);
      expect(first.filed).toBe(first.due);
      for (const x of [f, g]) {
        expect(await invitesOf(tx, as, x)).toMatchObject([
          { guardian_id: x.guardianId, student_id: x.studentId, related_id: x.studentId, requested_by: null, status: "queued" },
        ]);
      }
      expect(await file(tx, as)).toEqual({ due: 0, filed: 0 });
    }));

  it("files nothing with the real channel until the login is active and the text has its Zalo template id", () =>
    scenario(async (tx, as) => {
      const f = await family(tx, as);
      const real = [recording("zalo", "zalo")];
      await as(system);
      await tx.execute(sql`delete from message_channel_credential where channel = 'zalo'`);
      expect(await file(tx, as, real), "no login").toEqual({ due: 0, filed: 0 });
      await as(system);
      const store = createCredentialStore({ db: tx as unknown as Db });
      const cipher = createCredentialCipher(randomBytes(32).toString("base64"));
      await connectZaloCenter({ tenantId: A.id, accountId: "fake-oa-test", refreshToken: "fake-refresh-137" }, { cipher, store });
      expect(await file(tx, as, real), "no template id").toEqual({ due: 0, filed: 0 });
      await as(owner);
      await tx.execute(sql`insert into message_template (tenant_id, message_type, channel, revision, body, parameters, zalo_template_id, active, created_by)
        values (${A.id}, 'zalo_follow_invite', 'zalo', 1, 'Liên kết Zalo: {lien_ket_zalo}', ARRAY['lien_ket_zalo'], 'fake_zns_1', true, ${owner.userId})`);
      await as(system);
      await tx.execute(sql`update message_channel_credential set status = 'auth_failed' where channel = 'zalo'`);
      expect(await file(tx, as, real), "login refused").toEqual({ due: 0, filed: 0 });
      expect(await file(tx, as, []), "no Zalo channel at all").toEqual({ due: 0, filed: 0 });
      await as(system);
      await tx.execute(sql`update message_channel_credential set status = 'active' where channel = 'zalo'`);
      expect((await file(tx, as, real)).filed).toBeGreaterThan(0);
      expect(await invitesOf(tx, as, f)).toHaveLength(1);
    }));

  it("files nothing while another run holds the center's lock", () =>
    scenario(async (tx, as) => {
      await family(tx, as);
      await other.db.transaction(async (holder) => {
        await holder.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`zalo_invites:${A.id}`}, 0))`);
        expect(await file(tx, as)).toEqual({ due: 0, filed: 0 });
      });
      expect((await file(tx, as)).filed).toBeGreaterThan(0);
    }));

  it("files nothing while the message type is switched off", () =>
    scenario(async (tx, as) => {
      await family(tx, as);
      await as(owner);
      await saveMessageSetting({ tx }, owner, { type: "zalo_follow_invite", sendingMode: "automatic", enabled: false, expectedVersion: null });
      expect(await file(tx, as)).toEqual({ due: 0, filed: 0 });
    }));
});

describe("delivering the invitation", () => {
  it("sends by Zalo only, with a working code that only the channel gets", () =>
    scenario(async (tx, as) => {
      const { f, id } = await filed(tx, as);
      const [zalo, sms] = [recording("zalo"), recording("sms")];
      expect(await send(tx, id, deps(tx, [zalo, sms]))).toBe("sent");
      expect(sms.got).toEqual([]);
      expect(zalo.got).toHaveLength(1);
      const [m] = zalo.got;
      expect(m.phone).toBe(f.phone);
      const url = m.params.lien_ket_zalo;
      expect(url).toMatch(/^https:\/\/mau-a\.example\.test\/zalo#LK-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
      expect(url).not.toContain("LK-2222-2222-2222");
      expect(m.text).toContain(`Liên kết Zalo: ${url}`);
      expect(m.text).toContain(A.name);
      expect(m.text).not.toContain("Học viên mẫu");
      expect((await storedOnly(tx, as, f)).rendered_text).toContain("/zalo#***");
      expect((await storedOnly(tx, as, f)).rendered_text).not.toContain("LK-");
      await as(system);
      expect(await redeemLinkCode(tx, { code: url.split("#")[1], zaloUserId: "fake-zalo-137" })).toMatchObject({ outcome: "linked", guardianId: f.guardianId });
    }));

  it("is failed when Zalo refuses it, and nothing else is sent", () =>
    scenario(async (tx, as) => {
      const { f, id } = await filed(tx, as);
      const sms = recording("sms");
      expect(await send(tx, id, deps(tx, [recording("zalo", "fake", { ok: false, error: "rejected" }), sms]))).toBe("failed");
      expect(sms.got).toEqual([]);
      expect(await storedOnly(tx, as, f)).toMatchObject({ status: "failed", last_error_code: "rejected", channel: "fake" });
    }));

  it("waits for approval with the code left out of the stored text, then sends a real one", () =>
    scenario(async (tx, as) => {
      await as(owner);
      await saveMessageSetting({ tx }, owner, { type: "zalo_follow_invite", sendingMode: "staff_approval", enabled: true, expectedVersion: null });
      const { f, id } = await filed(tx, as);
      const zalo = recording("zalo");
      expect(await send(tx, id, deps(tx, [zalo]))).toBe("waiting_approval");
      expect(race.calls, "no code before approval").toBe(0);
      expect((await storedOnly(tx, as, f)).rendered_text).toContain("/zalo#***");
      await as(owner);
      expect(await approveMessages({ tx, jobs: recordingJobs() }, owner, { ids: [id] })).toMatchObject({ ok: true });
      expect(await send(tx, id, deps(tx, [zalo]))).toBe("sent");
      expect(zalo.got[0].params.lien_ket_zalo).toMatch(/#LK-/);
    }));

  it("is cancelled when the parent was linked meanwhile, or the switch is off", () =>
    scenario(async (tx, as) => {
      const linked = await filed(tx, as);
      await as(system);
      await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source)
        values (${A.id}, 'zalo', 'fake-zalo-linked', ${linked.f.guardianId}, 'simulator')`);
      const zalo = recording("zalo");
      expect(await send(tx, linked.id, deps(tx, [zalo]))).toBe("cancelled");
      const off = await filed(tx, as);
      expect(await send(tx, off.id, deps(tx, [zalo], { zaloLinking: () => false }))).toBe("cancelled");
      expect(zalo.got).toEqual([]);
      expect(race.calls).toBe(0);
    }));

  it("is skipped, with no code made, when consent was withdrawn between filing and pickup, and not filed again after new consent", () =>
    scenario(async (tx, as) => {
      const { f, id } = await filed(tx, as);
      // occurred_at is set: now() is the same instant for the whole test transaction.
      const decide = async (decision: "granted" | "withdrawn", minutes: number) => {
        await as(owner);
        await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id, note, occurred_at)
          values (${A.id}, ${f.studentId}, ${f.guardianId}, 'messages', ${decision}, 'staff', ${decision === "granted" ? "mau-1" : null}, ${owner.userId}, 'Ghi chú mẫu (FAKE)', now() + make_interval(mins => ${minutes}))`);
      };
      await decide("withdrawn", 1);
      const [zalo, sms] = [recording("zalo"), recording("sms")];
      expect(await send(tx, id, deps(tx, [zalo, sms]))).toBe("skipped_no_consent");
      expect([...zalo.got, ...sms.got]).toEqual([]);
      expect(race.calls).toBe(0);
      expect(await storedOnly(tx, as, f)).toMatchObject({ status: "skipped_no_consent", rendered_text: null });
      await decide("granted", 2);
      await file(tx, as);
      expect(await invitesOf(tx, as, f)).toHaveLength(1);
    }));

  it("starts again when the parent's number changed under it, and gives up into a retry if it keeps changing", () =>
    scenario(async (tx, as) => {
      const once = await filed(tx, as);
      const zalo = recording("zalo");
      race.stale = 1;
      expect(await send(tx, once.id, deps(tx, [zalo]))).toBe("sent");
      expect(race.calls).toBe(2);
      expect(zalo.got).toHaveLength(1);
      await as(system);
      // Only the code of the run that committed exists.
      expect(await redeemLinkCode(tx, { code: zalo.got[0].params.lien_ket_zalo.split("#")[1], zaloUserId: "fake-zalo-138" })).toMatchObject({ outcome: "linked" });

      const always = await filed(tx, as);
      Object.assign(race, { stale: 10, calls: 0 });
      expect(await send(tx, always.id, deps(tx, [zalo]))).toBe("retry_scheduled");
      expect(race.calls).toBe(3);
      expect(await storedOnly(tx, as, always.f)).toMatchObject({ status: "queued", rendered_text: null, last_error_code: "internal_error" });
    }));

  it("gets no code when the database says the message is not to be sent", () =>
    scenario(async (tx, as) => {
      const { id } = await filed(tx, as);
      expect(await send(tx, id, deps(tx, [recording("zalo")]))).toBe("sent");
      await as(system);
      expect(await createInviteLinkCode(tx, { messageId: id, phone: "0000000000" })).toBeNull();
    }));
});
