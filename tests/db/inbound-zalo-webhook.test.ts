// The incoming Zalo webhook and storeInboundMessage (issue #135, ADR 0027) against the real database, as the APP
// role: signature, storing once, matching by link only, two centers kept apart, the answers and the logs. These
// cases COMMIT rows (the route opens its own transactions). No role may delete inbound messages, so the owner lifts
// forced row security inside the clean-up transaction, in each center's context.
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { setRequestContext } from "@/db/tenant";
import { buildAbsenceQuickReply } from "@/lib/messaging/inbound/quick-reply";
import { storeInboundMessage } from "@/lib/messaging/inbound/store";
import { metrics } from "@/lib/observability/metrics";
import { POST } from "@/app/api/webhooks/zalo/route";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const config = vi.hoisted(() => ({ secret: undefined as string | undefined, databaseDown: false }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: () => ({ ...actual.env(), ZALO_APP_ID: "fake-app", ZALO_WEBHOOK_SECRET: config.secret }) };
});
vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    resolveTenantByChannelAccount: (...args: Parameters<typeof actual.resolveTenantByChannelAccount>) =>
      config.databaseDown
        ? // Shaped like a driver error: the message holds the query's values, one of them looking like a stack frame.
          Promise.reject(
            new Error("Failed query: insert\nparams: fake-oa,secretive-text\n    at secretive-frame", {
              cause: Object.assign(new Error("secretive-detail"), { code: "57P01" }),
            }),
          )
        : actual.resolveTenantByChannelAccount(...args),
  };
});

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const SECRET = "fake-webhook-secret-0001";
const oa = (t: SeedTenant) => `fake-oa-${t.subdomain}`;
const linkedSender = (t: SeedTenant) => `fake-zalo-user-${t.subdomain}-1`;
const PREFIX = "test135-";

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
const hashed: string[] = [];
async function asSystem<T>(db: Db, t: SeedTenant, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await setRequestContext(tx, { actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
    return fn(tx);
  });
}
type Row = { external_id: string; sender_zalo_user_id: string; matched_guardian_id: string | null; body: string | null; payload: unknown; status: string; received_at: string };
/** This file's rows of a center. */
const stored = (t: SeedTenant) =>
  asSystem(app.db, t, async (tx) =>
    (await tx.execute(sql`select external_id, sender_zalo_user_id, matched_guardian_id, body, payload, status, received_at from inbound_message
      where external_id like ${`${PREFIX}%`} or external_id like 'sha256:%' order by external_id`)) as unknown as Row[],
  );

afterEach(async () => {
  config.secret = SECRET;
  config.databaseDown = false;
  vi.restoreAllMocks();
  for (const t of [A, B]) {
    await asSystem(owner.db, t, async (tx) => {
      await tx.execute(sql`alter table inbound_message no force row level security`);
      await tx.execute(sql`delete from inbound_message where tenant_id = ${t.id} and external_id like ${`${PREFIX}%`}`);
      for (const id of hashed) await tx.execute(sql`delete from inbound_message where tenant_id = ${t.id} and external_id = ${id}`);
      await tx.execute(sql`alter table inbound_message force row level security`);
      await tx.execute(sql`update tenant set status = 'active' where id = ${t.id}`);
    });
    expect(await stored(t)).toEqual([]);
  }
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

type Options = { oaId?: string; sender?: string; msgId?: string | null; text?: string; appId?: string; event?: string; timestamp?: string };
function body(o: Options = {}): string {
  return JSON.stringify({
    app_id: o.appId ?? "fake-app",
    event_name: o.event ?? "user_send_text",
    timestamp: o.timestamp ?? "1700000000000",
    sender: { id: o.sender ?? linkedSender(A) },
    recipient: { id: o.oaId ?? oa(A) },
    message: { ...(o.msgId !== null && { msg_id: o.msgId ?? `${PREFIX}${randomUUID()}` }), text: o.text ?? "Con xin nghỉ (mẫu)" },
  });
}
const sign = (raw: string, secret = SECRET, appId = "fake-app") =>
  `mac=${createHash("sha256").update(appId + raw + (JSON.parse(raw) as { timestamp: string }).timestamp + secret).digest("hex")}`;
function send(raw: string, signature: string | null = sign(raw)) {
  return POST(new Request("http://localhost/api/webhooks/zalo", { method: "POST", body: raw, headers: signature ? { "x-zevent-signature": signature } : {} }));
}
config.secret = SECRET;

describe("POST /api/webhooks/zalo", () => {
  it("stores a signed message of a linked parent once, also when delivered again and at the same time", async () => {
    const raw = body({ msgId: `${PREFIX}once` });
    expect((await Promise.all([send(raw), send(raw), send(raw), send(raw)])).map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect((await send(raw)).status).toBe(200);
    const rows = await stored(A);
    expect(rows).toEqual([expect.objectContaining({ external_id: `${PREFIX}once`, status: "received", body: "Con xin nghỉ (mẫu)", payload: null })]);
    expect(rows[0].matched_guardian_id).not.toBeNull();
    expect(new Date(rows[0].received_at).getTime()).toBe(1_700_000_000_000);
  });

  it("answers 401 and writes nothing without a right signature and app id", async () => {
    const raw = body();
    const wrongApp = body({ appId: "other-app" });
    for (const response of [
      await send(raw, null),
      await send(raw, `mac=${"0".repeat(64)}`),
      await send(raw, sign(raw, "another-fake-secret-01")),
      await send(wrongApp, sign(wrongApp, SECRET, "other-app")),
      await send(raw.replace("mẫu", "khác"), sign(raw)),
    ]) {
      expect(response.status).toBe(401);
    }
    const notJson = await POST(new Request("http://localhost/api/webhooks/zalo", { method: "POST", body: "x", headers: { "x-zevent-signature": `mac=${"0".repeat(64)}` } }));
    expect(notJson.status).toBe(401);
    expect(await stored(A)).toEqual([]);
  });

  it("does not exist without the secret", async () => {
    const raw = body();
    config.secret = undefined;
    expect((await send(raw)).status).toBe(404);
    expect(await stored(A)).toEqual([]);
  });

  it("refuses a large body and a signed event it cannot read, and ignores other events", async () => {
    expect((await send(body({ text: "a".repeat(70_000) }))).status).toBe(413);
    expect((await send(body({ sender: "not an id" }))).status).toBe(400);
    expect((await send(body({ event: "follow" }))).status).toBe(200);
    expect(await stored(A)).toEqual([]);
  });

  it("answers 200 and stores nothing for an unknown account and a suspended center", async () => {
    expect((await send(body({ oaId: "no-such-oa" }))).status).toBe(200);
    await asSystem(owner.db, A, (tx) => tx.execute(sql`update tenant set status = 'suspended' where id = ${A.id}`));
    expect((await send(body())).status).toBe(200);
    await asSystem(owner.db, A, (tx) => tx.execute(sql`update tenant set status = 'active' where id = ${A.id}`));
    expect(await stored(A)).toEqual([]);
    expect(await stored(B)).toEqual([]);
  });

  it("answers 500 when the database fails, so Zalo sends it again, and reports the error without its values", async () => {
    config.databaseDown = true;
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const counted = vi.spyOn(metrics(), "countError");
    expect((await send(body())).status).toBe(500);
    expect(info.mock.calls.flat().join(" ")).toBe("zalo webhook: event=user_send_text outcome=error");
    expect(counted).toHaveBeenCalledWith("/api/webhooks/zalo", "route");
    const report = error.mock.calls.flat().join(" ");
    expect(JSON.parse(report)).toMatchObject({ kind: "error", source: "web", route: "/api/webhooks/zalo", errorClass: "Error", code: "57P01" });
    expect(report).not.toMatch(/secretive|fake-oa|params|Failed query|fake-zalo-user/);
  });

  it("never stores a center's message into, or matches it to, another center", async () => {
    // B's linked parent writes to A's account: stored in A, unmatched; nothing in B.
    expect((await send(body({ sender: linkedSender(B), msgId: `${PREFIX}cross` }))).status).toBe(200);
    expect(await stored(A)).toEqual([expect.objectContaining({ external_id: `${PREFIX}cross`, matched_guardian_id: null, status: "needs_review" })]);
    expect(await stored(B)).toEqual([]);
    expect((await send(body({ oaId: oa(B), sender: linkedSender(B), msgId: `${PREFIX}own` }))).status).toBe(200);
    expect((await stored(B)).map((r) => [r.external_id, r.matched_guardian_id !== null])).toEqual([[`${PREFIX}own`, true]]);
    expect(await stored(A)).toHaveLength(1);
  });

  it("gives a message without an id the hash of its body, stored once", async () => {
    const raw = body({ msgId: null });
    const id = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    hashed.push(id);
    expect((await send(raw)).status).toBe(200);
    expect((await send(raw)).status).toBe(200);
    expect((await stored(A)).map((r) => r.external_id)).toEqual([id]);
  });

  it("logs the event and outcome only", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.join(" ")));
    const raw = body({ text: "secretive-text", msgId: `${PREFIX}log` });
    await send(raw);
    await send(raw);
    await send(raw, null);
    await send(body({ oaId: "no-such-oa" }));
    expect(lines).toEqual([
      "zalo webhook: event=user_send_text outcome=stored",
      "zalo webhook: event=user_send_text outcome=duplicate",
      "zalo webhook: outcome=refused",
      "zalo webhook: event=user_send_text outcome=no_center",
    ]);
  });
});

describe("storeInboundMessage", () => {
  const message = (over: Partial<Parameters<typeof storeInboundMessage>[1]> = {}) => ({
    externalId: `${PREFIX}${randomUUID()}`,
    senderId: linkedSender(A),
    sentAt: null,
    content: { type: "text" as const, text: "Xin chào" },
    ...over,
  });

  it("stores a quick reply parsed, a picture without its file, and a future time as now", async () => {
    const reply = buildAbsenceQuickReply({ reason: "sick" });
    expect(await storeInboundMessage(A.id, message({ externalId: `${PREFIX}a`, content: { type: "text", text: reply } }), app.db)).toEqual({ outcome: "stored", matched: true });
    const picture = message({ externalId: `${PREFIX}b`, senderId: `${PREFIX}nobody`, sentAt: new Date(Date.now() + 86_400_000), content: { type: "unsupported", event: "user_send_image", caption: null } });
    expect(await storeInboundMessage(A.id, picture, app.db)).toEqual({ outcome: "stored", matched: false });
    expect(await storeInboundMessage(A.id, picture, app.db)).toEqual({ outcome: "duplicate", matched: false });
    const [a, b] = await stored(A);
    expect(a).toMatchObject({ body: null, status: "received", payload: { kind: "absence", version: 1, reason: "sick" } });
    expect(b).toMatchObject({ body: null, status: "needs_review", matched_guardian_id: null, payload: { kind: "unsupported", event: "user_send_image" } });
    expect(new Date(b.received_at).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
  });
});
