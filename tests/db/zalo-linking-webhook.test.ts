// Linking through the signed webhook (issue #137, ADR 0029 §2 to §5) against the real database, as the APP role:
// link codes, shared phone numbers, follow events and the switches. These cases COMMIT rows (the route opens its
// own transactions), so the owner removes them with forced row security lifted inside the clean-up transaction.
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { setRequestContext } from "@/db/tenant";
import { generateLinkCode, hashLinkCode } from "@/lib/messaging/zalo-link/code";
import { POST } from "@/app/api/webhooks/zalo/route";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const config = vi.hoisted(() => ({ linking: "on" as "on" | "off", proven: "on" as "on" | "off" }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    env: () => ({
      ...actual.env(),
      ZALO_APP_ID: "fake-app",
      ZALO_WEBHOOK_SECRET: "fake-webhook-secret-0001",
      FEATURE_ZALO_LINKING: config.linking,
      ZALO_SHARED_PHONE_PROVEN: config.proven,
    }),
  };
});

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const PREFIX = "test137-";
// A seeded parent without a link.
const parent = A.records.studentGuardians.at(-1)!.guardianId;

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
let phone: string;

async function asSystem<T>(db: Db, t: SeedTenant, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setRequestContext(tx, { actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
    return fn(tx);
  });
}
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
/** As the owner role with forced row security lifted for these tables. */
async function unforced<T>(t: SeedTenant, tables: string[], fn: (tx: Tx) => Promise<T>): Promise<T> {
  return asSystem(owner.db, t, async (tx) => {
    for (const name of tables) await tx.execute(sql.raw(`alter table ${name} no force row level security`));
    const out = await fn(tx);
    for (const name of tables) await tx.execute(sql.raw(`alter table ${name} force row level security`));
    return out;
  });
}

type Row = { sender: string; guardian: string | null; body: string | null; payload: unknown; status: string; phone: string | null };
const stored = (t: SeedTenant = A) =>
  asSystem(app.db, t, (tx) =>
    rows<Row>(
      tx,
      sql`select sender_zalo_user_id as sender, matched_guardian_id as guardian, body, payload, status, sender_phone as phone
            from inbound_message where sender_zalo_user_id like ${`${PREFIX}%`} order by created_at, id`,
    ),
  );
const links = () =>
  asSystem(app.db, A, (tx) =>
    rows<{ sender: string; source: string; unfollowed: boolean }>(
      tx,
      sql`select external_user_id as sender, source, unfollowed_at is not null as unfollowed
            from guardian_channel_link where external_user_id like ${`${PREFIX}%`} order by 1`,
    ),
  );

async function makeCode(expiresIn = "1 day"): Promise<string> {
  const code = generateLinkCode();
  await unforced(A, ["guardian_link_code"], (tx) =>
    tx.execute(sql`insert into guardian_link_code (tenant_id, channel, guardian_id, source, code_hash, expires_at)
      values (${A.id}, 'zalo', ${parent}, 'invitation', ${hashLinkCode(code)}, now() + ${expiresIn}::interval)`),
  );
  return code;
}

async function clean(): Promise<void> {
  for (const t of [A, B]) {
    await unforced(t, ["inbound_message", "guardian_link_code", "guardian_channel_link", "audit_log"], async (tx) => {
      await tx.execute(sql`delete from inbound_message where tenant_id = ${t.id} and sender_zalo_user_id like ${`${PREFIX}%`}`);
      if (t !== A) return;
      await tx.execute(sql`delete from guardian_link_code where tenant_id = ${t.id} and guardian_id = ${parent}`);
      await tx.execute(sql`delete from guardian_channel_link where tenant_id = ${t.id} and external_user_id like ${`${PREFIX}%`}`);
      await tx.execute(sql`delete from audit_log where tenant_id = ${t.id} and action = 'guardian.channel_linked' and entity_id = ${parent}`);
    });
  }
}

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  await clean();
  const [g] = await unforced(A, ["guardian"], (tx) => rows<{ phone: string }>(tx, sql`select phone from guardian where id = ${parent}`));
  phone = g.phone;
});
beforeEach(() => {
  config.linking = "on";
  config.proven = "on";
});
afterEach(async () => {
  vi.restoreAllMocks();
  await clean();
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

async function send(event: Record<string, unknown>): Promise<number> {
  const timestamp = (event.timestamp as string | undefined) ?? String(Date.now());
  const raw = JSON.stringify({ app_id: "fake-app", ...event, timestamp });
  const mac = createHash("sha256").update(`fake-app${raw}${timestamp}fake-webhook-secret-0001`).digest("hex");
  const response = await POST(new Request("http://localhost/api/webhooks/zalo", { method: "POST", body: raw, headers: { "x-zevent-signature": `mac=${mac}` } }));
  return response.status;
}
const text = (sender: string, value: string, o: { msgId?: string; t?: SeedTenant } = {}) => ({
  event_name: "user_send_text",
  sender: { id: sender },
  recipient: { id: `fake-oa-${(o.t ?? A).subdomain}` },
  message: { msg_id: o.msgId ?? `${PREFIX}${randomUUID()}`, text: value },
});
const share = (sender: string, number: string) => ({
  event_name: "user_submit_info",
  sender: { id: sender },
  recipient: { id: `fake-oa-${A.subdomain}` },
  info: { phone: number, name: "Tên thử (FAKE)", address: "Địa chỉ thử (FAKE)" },
});
const follow = (sender: string, type: "follow" | "unfollow", at = Date.now()) => ({
  event_name: type,
  oa_id: `fake-oa-${A.subdomain}`,
  follower: { id: sender },
  timestamp: String(at),
});
function captureLogs(): string[] {
  const lines: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.join(" ")));
  return lines;
}

describe("a link code sent to the Official Account", () => {
  it("links the sender, stores no message, and names the parent on earlier messages", async () => {
    const sender = `${PREFIX}one`;
    const code = await makeCode();
    const lines = captureLogs();
    expect(await send(text(sender, "Xin chào (mẫu)"))).toBe(200);
    const sent = text(sender, ` ${code.toLowerCase()} `);
    // Also delivered twice at the same moment.
    expect(await Promise.all([send(sent), send(sent)])).toEqual([200, 200]);
    expect(await links()).toEqual([{ sender, source: "invitation", unfollowed: false }]);
    expect(await stored()).toEqual([expect.objectContaining({ guardian: parent, body: "Xin chào (mẫu)", status: "needs_review" })]);
    expect(lines).toEqual([
      "zalo webhook: event=user_send_text outcome=stored",
      "zalo webhook: event=user_send_text outcome=linked",
      "zalo webhook: event=user_send_text outcome=linked",
    ]);
  });

  it("stores a code that does not work for review without the code, once", async () => {
    const expired = await makeCode("-1 minute");
    const good = await makeCode();
    const msgId = `${PREFIX}expired`;
    for (let i = 0; i < 2; i++) expect(await send(text(`${PREFIX}two`, expired, { msgId }))).toBe(200);
    expect(await send(text(`${PREFIX}two`, generateLinkCode()))).toBe(200);
    expect(await send(text(`${PREFIX}two`, good))).toBe(200);
    expect(await send(text(`${PREFIX}three`, good))).toBe(200);
    const all = await stored();
    // The link made by the good code settles the sender's two waiting rows.
    expect(all.map((r) => [r.sender, r.body, r.payload, r.status])).toEqual([
      [`${PREFIX}two`, null, { kind: "link_code", outcome: "expired" }, "processed"],
      [`${PREFIX}two`, null, { kind: "link_code", outcome: "unknown" }, "processed"],
      [`${PREFIX}three`, null, { kind: "link_code", outcome: "used" }, "needs_review"],
    ]);
    expect(JSON.stringify(all)).not.toContain("LK-");
  });

  it("works only in its own center", async () => {
    const code = await makeCode();
    expect(await send(text(`${PREFIX}b`, code, { t: B }))).toBe(200);
    expect(await stored(B)).toEqual([expect.objectContaining({ guardian: null, body: null, payload: { kind: "link_code", outcome: "unknown" } })]);
    expect(await links()).toEqual([]);
    expect(await stored(A)).toEqual([]);
  });

  it("keeps no code inside a longer text", async () => {
    const code = await makeCode();
    expect(await send(text(`${PREFIX}four`, `Mã của tôi là ${code.replaceAll("-", " ").toLowerCase()}`))).toBe(200);
    expect((await stored()).map((r) => r.body)).toEqual(["Mã của tôi là ***"]);
    expect(await links()).toEqual([]);
  });
});

describe("a shared phone number", () => {
  it("links a proven number of one parent and stores nothing", async () => {
    const sender = `${PREFIX}phone`;
    expect(await send(share(sender, `84${phone.slice(1)}`))).toBe(200);
    expect(await links()).toEqual([{ sender, source: "shared_phone", unfollowed: false }]);
    expect(await stored()).toEqual([]);
  });

  it("is stored once for review when it does not link, with the number and nothing else of the form", async () => {
    config.proven = "off";
    const event = share(`${PREFIX}unproven`, phone);
    for (let i = 0; i < 2; i++) expect(await send({ ...event, timestamp: "1700000000000" })).toBe(200);
    config.proven = "on";
    expect(await send(share(`${PREFIX}nobody`, "0100999999"))).toBe(200);
    expect(await send(share(`${PREFIX}bad`, "12"))).toBe(200);
    expect(await links()).toEqual([]);
    const all = await stored();
    expect(all.map((r) => [r.payload, r.phone, r.guardian, r.body, r.status])).toEqual([
      [{ kind: "contact", outcome: "unproven" }, phone, null, null, "needs_review"],
      [{ kind: "contact", outcome: "no_match" }, "0100999999", null, null, "needs_review"],
      [{ kind: "contact", outcome: "invalid_phone" }, null, null, null, "needs_review"],
    ]);
    expect(JSON.stringify(all)).not.toContain("FAKE");
  });
});

describe("follow and unfollow", () => {
  it("marks a linked person, ignores a late older event, and keeps nothing of a stranger", async () => {
    const sender = `${PREFIX}follow`;
    await send(share(sender, phone));
    const lines = captureLogs();
    const before = Date.now() - 60_000;
    expect(await send(follow(sender, "unfollow"))).toBe(200);
    expect((await links())[0].unfollowed).toBe(true);
    expect(await send(follow(sender, "follow", before))).toBe(200);
    expect((await links())[0].unfollowed).toBe(true);
    expect(await send(follow(sender, "follow", Date.now() + 1))).toBe(200);
    expect((await links())[0].unfollowed).toBe(false);
    expect(await send(follow(`${PREFIX}stranger`, "follow"))).toBe(200);
    expect(await links()).toHaveLength(1);
    expect(await stored()).toEqual([]);
    expect(lines).toEqual([
      "zalo webhook: event=unfollow outcome=updated",
      "zalo webhook: event=follow outcome=unchanged",
      "zalo webhook: event=follow outcome=updated",
      "zalo webhook: event=follow outcome=unchanged",
    ]);
  });
});

describe("with FEATURE_ZALO_LINKING off", () => {
  it("reads no code, follow event or shared phone, and still keeps no code", async () => {
    config.linking = "off";
    const code = await makeCode();
    const lines = captureLogs();
    for (const event of [share(`${PREFIX}off`, phone), follow(`${PREFIX}off`, "follow"), text(`${PREFIX}off`, code)]) {
      expect(await send(event)).toBe(200);
    }
    expect(await links()).toEqual([]);
    expect((await stored()).map((r) => [r.body, r.payload])).toEqual([["***", null]]);
    expect(lines).toEqual([
      "zalo webhook: event=user_submit_info outcome=ignored",
      "zalo webhook: event=follow outcome=ignored",
      "zalo webhook: event=user_send_text outcome=stored",
    ]);
  });
});
