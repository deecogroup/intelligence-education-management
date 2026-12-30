// Contract tests of the Zalo adapter against recorded answers (issue #81 AC5, ADR 0020 §6). The
// fixtures in ./fixtures are written by hand from our reading of Zalo's documentation (ADR 0020:
// "unverified"), so they test our reading of the API, not Zalo's. No network: `fetch` is injected.
// Phone numbers, ids and tokens are fake.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createCredentialCipher, credentialAad } from "../credentials/cipher";
import { connectZaloCenter } from "../credentials/connect";
import type { CredentialRow, CredentialStore } from "../credentials/store";
import type { QueueChannelMessage } from "../queue/channels";
import { createZaloChannel, zaloPhone } from "./channel";
import { ZALO_FOLLOWER_URL, ZALO_TEMPLATE_URL, ZALO_TOKEN_URL, createZaloClient, type FetchLike } from "./client";
import { createTokenManager } from "./token";

const T = "00000000-0000-4000-8000-0000000000a1";
const NOW = new Date("2026-12-22T03:00:00.000Z");

type Fixture = { status: number; body: unknown };
const fixture = (name: string): Fixture => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const respond = (f: Fixture | string): Response => {
  const fx = typeof f === "string" ? fixture(f) : f;
  // An unreadable answer is not JSON at all.
  return new Response(fx.body === null ? "<html>gateway</html>" : JSON.stringify(fx.body), { status: fx.status });
};

type Call = { url: string; headers: Record<string, string>; body: string };

/** A fake fetch that answers the next fixture of its url, and records the calls. */
function fakeFetch(script: Record<string, (string | Error)[]>) {
  const calls: Call[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    const next = script[url]?.shift();
    if (next === undefined) throw new Error(`unscripted call to ${url}`);
    if (next instanceof Error) throw next;
    return respond(next);
  };
  return { fetch: vi.fn(f), calls };
}

/** An in-memory store with the lease rules of the real one. */
function memoryStore(initial: Partial<CredentialRow> | null) {
  const row: (CredentialRow & { leaseId: string | null; leaseUntil: Date | null }) | null = initial
    ? {
        accountId: "fake-oa",
        status: "active",
        refreshTokenEncrypted: "",
        accessTokenEncrypted: null,
        accessTokenExpiresAt: null,
        refreshedAt: NOW,
        leaseId: null,
        leaseUntil: null,
        ...initial,
      }
    : null;
  const pub = (): CredentialRow | null => (row ? { ...row } : null);
  const store = {
    read: async () => pub(),
    claimLease: vi.fn(async (_t: string, id: string, now: Date) => {
      if (!row || row.status !== "active" || (row.leaseUntil && row.leaseUntil > now)) return null;
      row.leaseId = id;
      row.leaseUntil = new Date(now.getTime() + 60_000);
      return pub();
    }),
    storeRefreshed: vi.fn(async (_t: string, id: string, v: { refreshTokenEncrypted: string; accessTokenEncrypted: string; accessTokenExpiresAt: Date; now: Date }) => {
      if (!row || row.leaseId !== id) return false;
      Object.assign(row, v, { refreshedAt: v.now, leaseId: null, leaseUntil: null });
      return true;
    }),
    releaseLease: vi.fn(async (_t: string, id: string) => {
      if (row?.leaseId === id) Object.assign(row, { leaseId: null, leaseUntil: null });
    }),
    markAuthFailed: vi.fn(async (_t: string, id: string) => {
      if (row?.leaseId === id) Object.assign(row, { status: "auth_failed", leaseId: null, leaseUntil: null });
    }),
    isStale: async (_t: string, now: Date) => !!row && row.status === "active" && row.refreshedAt.getTime() < now.getTime() - 30 * 86_400_000,
    connect: vi.fn(),
  };
  return { store: store as unknown as CredentialStore, raw: store, get row() { return row!; }, set: (p: Partial<CredentialRow>) => Object.assign(row!, p) };
}

function setup(opts: { script: Record<string, (string | Error)[]>; row?: "valid" | "expiring" | "none" | "auth_failed"; production?: boolean; log?: (l: string) => void }) {
  const cipher = createCredentialCipher(randomBytes(32).toString("base64"));
  const enc = (v: string, kind: "refresh" | "access") => cipher.encrypt(v, credentialAad(T, "zalo", kind));
  const kind = opts.row ?? "valid";
  const mem = memoryStore(
    kind === "none"
      ? null
      : {
          refreshTokenEncrypted: enc("fake-refresh-1", "refresh"),
          accessTokenEncrypted: enc("fake-access-1", "access"),
          accessTokenExpiresAt: new Date(NOW.getTime() + (kind === "expiring" ? 2 * 60_000 : 6 * 3600_000)),
          status: kind === "auth_failed" ? "auth_failed" : "active",
        },
  );
  const ff = fakeFetch(opts.script);
  const client = createZaloClient({ appId: "fake-app", appSecret: "fake-secret", fetch: ff.fetch });
  const tokens = createTokenManager({ store: mem.store, cipher, client, now: () => NOW, sleep: async () => undefined, log: opts.log });
  const channel = createZaloChannel({ client, tokens, production: opts.production ?? false, log: opts.log });
  return { mem, ff, cipher, channel, tokens, enc };
}

const message = (over: Partial<QueueChannelMessage> = {}): QueueChannelMessage => ({
  tenantId: T,
  messageId: "00000000-0000-4000-8000-0000000000b2",
  phone: "0912345678",
  text: "Xin chao",
  zaloTemplateId: "fake-template-1",
  params: { ten_hoc_vien: "Hoc vien A" },
  zaloUserId: null,
  ...over,
});
const json = (c: Call) => JSON.parse(c.body) as Record<string, unknown>;

describe("ZNS template message (AC1, AC5)", () => {
  it("sends with the access token header, our placeholder names and the message id as tracking id", async () => {
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: ["template-success"] }, production: true });
    const r = await t.channel.send(message());
    expect(r).toEqual({ ok: true, providerMessageId: "fake-msg-001", costVnd: 0 });
    const [c] = t.ff.calls;
    expect(c.headers.access_token).toBe("fake-access-1");
    expect(json(c)).toEqual({
      phone: "84912345678",
      template_id: "fake-template-1",
      template_data: { ten_hoc_vien: "Hoc vien A" },
      tracking_id: "00000000-0000-4000-8000-0000000000b2",
    });
  });

  it("sends in development mode everywhere but production", async () => {
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: ["template-success"] }, production: false });
    await t.channel.send(message());
    expect(json(t.ff.calls[0]).mode).toBe("development");
  });

  it("maps rate limits (HTTP 429 or the body code) to send_failed, to be retried", async () => {
    for (const f of ["template-rate-limit", "template-rate-limit-body"]) {
      const t = setup({ script: { [ZALO_TEMPLATE_URL]: [f] } });
      expect(await t.channel.send(message())).toEqual({ ok: false, error: "send_failed" });
    }
  });

  it("maps an unapproved template and a person Zalo cannot reach to rejected, an invalid number to invalid_phone", async () => {
    expect(await setup({ script: { [ZALO_TEMPLATE_URL]: ["template-invalid-template"] } }).channel.send(message())).toEqual({ ok: false, error: "rejected" });
    expect(await setup({ script: { [ZALO_TEMPLATE_URL]: ["template-invalid-phone"] } }).channel.send(message())).toEqual({ ok: false, error: "invalid_phone" });
  });

  it("rejects and raises the balance alert when there is no balance or quota", async () => {
    const r = await setup({ script: { [ZALO_TEMPLATE_URL]: ["template-no-balance"] } }).channel.send(message());
    expect(r).toEqual({ ok: false, error: "rejected", alert: "channel_balance" });
  });

  it("maps an app that is not permitted to channel_auth_failed", async () => {
    expect(await setup({ script: { [ZALO_TEMPLATE_URL]: ["template-app-not-permitted"] } }).channel.send(message())).toEqual({ ok: false, error: "channel_auth_failed" });
  });

  it("retries an unknown code later (send_failed) and treats a 5xx the same", async () => {
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: [{ status: 200, body: { error: -99999 } } as never, "token-5xx"] as never } });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "send_failed" });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "send_failed" });
  });

  it("reports send_unknown when the request went out and no answer came (timeout, reset, unreadable)", async () => {
    const timeout = Object.assign(new Error("aborted"), { name: "TimeoutError" });
    for (const next of [timeout, new Error("socket hang up"), "template-unreadable"]) {
      const t = setup({ script: { [ZALO_TEMPLATE_URL]: [next] } });
      expect(await t.channel.send(message())).toEqual({ ok: false, error: "send_unknown" });
    }
  });

  it("reports send_failed when the connection never opened", async () => {
    const refused = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    expect(await setup({ script: { [ZALO_TEMPLATE_URL]: [refused] } }).channel.send(message())).toEqual({ ok: false, error: "send_failed" });
  });

  it("uses the 10 second timeout", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: ["template-success"] } });
    await t.channel.send(message());
    expect(spy).toHaveBeenCalledWith(10_000);
    spy.mockRestore();
  });

  it("refuses fake and non-mobile numbers before any call, and a message without a registered template", async () => {
    const t = setup({ script: {} });
    expect(await t.channel.send(message({ phone: "0100000001" }))).toEqual({ ok: false, error: "fake_phone_refused" });
    expect(await t.channel.send(message({ phone: "0281234567" }))).toEqual({ ok: false, error: "invalid_phone" });
    expect(await t.channel.send(message({ zaloTemplateId: null }))).toEqual({ ok: false, error: "template_missing" });
    expect(t.ff.calls).toHaveLength(0);
  });

  it("writes the country code form", () => {
    expect(zaloPhone("0912345678")).toBe("84912345678");
  });
});

describe("follower message", () => {
  it("is sent in production by Zalo user id with the rendered text", async () => {
    const t = setup({ script: { [ZALO_FOLLOWER_URL]: ["follower-success"] }, production: true });
    const r = await t.channel.send(message({ zaloUserId: "fake-user", zaloTemplateId: null, phone: "0100000001" }));
    expect(r).toEqual({ ok: true, providerMessageId: "fake-follower-001", costVnd: 0 });
    expect(json(t.ff.calls[0])).toEqual({ recipient: { user_id: "fake-user" }, message: { text: "Xin chao" } });
  });

  it("is refused outside production (it has no development mode)", async () => {
    const t = setup({ script: {} });
    expect(await t.channel.send(message({ zaloUserId: "fake-user" }))).toEqual({ ok: false, error: "rejected" });
    expect(t.ff.calls).toHaveLength(0);
  });
});

describe("follower message with buttons (#136)", () => {
  const buttons = [
    { kind: "quick_reply" as const, title: "Nguyễn Văn An (Mẫu)", payload: "#iem/absence/1?reason=sick" },
    { kind: "link" as const, title: "x".repeat(120), url: "https://mau-a.example.test/portal/absence" },
  ];

  it("becomes a button template, titles cut at 100 characters", async () => {
    const t = setup({ script: { [ZALO_FOLLOWER_URL]: ["follower-success"] }, production: true });
    await t.channel.send(message({ zaloUserId: "fake-user", buttons }));
    const body = JSON.parse(t.ff.calls.find((c) => c.url === ZALO_FOLLOWER_URL)!.body);
    expect(body.message.attachment).toEqual({
      type: "template",
      payload: {
        buttons: [
          { title: "Nguyễn Văn An (Mẫu)", type: "oa.query.hide", payload: "#iem/absence/1?reason=sick" },
          { title: "x".repeat(100), type: "oa.open.url", payload: { url: "https://mau-a.example.test/portal/absence" } },
        ],
      },
    });
  });

  it("is still refused outside production", async () => {
    const t = setup({ script: {} });
    expect(await t.channel.send(message({ zaloUserId: "fake-user", buttons }))).toEqual({ ok: false, error: "rejected" });
    expect(t.ff.calls).toEqual([]);
  });
});

describe("access token (AC3, ADR 0020 §4)", () => {
  it("refreshes a token with under 5 minutes left, stores both new tokens encrypted and sends with the new one", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-ok"], [ZALO_TEMPLATE_URL]: ["template-success"] } });
    expect((await t.channel.send(message())).ok).toBe(true);
    const [refresh, send] = t.ff.calls;
    expect(refresh.url).toBe(ZALO_TOKEN_URL);
    expect(refresh.headers.secret_key).toBe("fake-secret");
    expect(new URLSearchParams(refresh.body).get("refresh_token")).toBe("fake-refresh-1");
    expect(new URLSearchParams(refresh.body).get("grant_type")).toBe("refresh_token");
    expect(send.headers.access_token).toBe("fake-access-2");
    expect(t.mem.row.accessTokenEncrypted).not.toContain("fake-access-2");
    expect(t.cipher.decrypt(t.mem.row.refreshTokenEncrypted, credentialAad(T, "zalo", "refresh"))).toBe("fake-refresh-2");
    expect(t.cipher.decrypt(t.mem.row.accessTokenEncrypted!, credentialAad(T, "zalo", "access"))).toBe("fake-access-2");
    expect(t.mem.row.accessTokenExpiresAt).toEqual(new Date(NOW.getTime() + 90_000_000));
    expect(t.mem.row.leaseId).toBeNull();
  });

  it("refreshes once and sends again when Zalo refuses the access token", async () => {
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: ["template-token-expired", "template-success"], [ZALO_TOKEN_URL]: ["token-ok"] } });
    expect((await t.channel.send(message())).ok).toBe(true);
    expect(t.ff.calls.map((c) => c.url)).toEqual([ZALO_TEMPLATE_URL, ZALO_TOKEN_URL, ZALO_TEMPLATE_URL]);
    expect(t.ff.calls[2].headers.access_token).toBe("fake-access-2");
  });

  it("fails with channel_auth_failed when the fresh token is refused too, without a third send", async () => {
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: ["template-token-expired", "template-token-expired"], [ZALO_TOKEN_URL]: ["token-ok"] } });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "channel_auth_failed" });
    expect(t.ff.calls).toHaveLength(3);
    expect(t.mem.row.status).toBe("active");
  });

  it("marks the login auth_failed when Zalo refuses the refresh token itself, and stops sending", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-refresh-refused"] } });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "channel_auth_failed" });
    expect(t.mem.row.status).toBe("auth_failed");
    expect(t.mem.row.leaseId).toBeNull();
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "channel_auth_failed" });
    expect(t.ff.calls).toHaveLength(1);
  });

  it("keeps the login active when the app id or secret is refused (a platform fault)", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-app-refused"] } });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "channel_auth_failed" });
    expect(t.mem.row.status).toBe("active");
    expect(t.mem.row.leaseId).toBeNull();
  });

  it("keeps the login active when a value does not decrypt (key lost or changed)", async () => {
    const t = setup({ script: {} });
    const other = createCredentialCipher(randomBytes(32).toString("base64"));
    t.mem.set({ accessTokenEncrypted: other.encrypt("x", credentialAad(T, "zalo", "access")) });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "channel_auth_failed" });
    expect(t.mem.row.status).toBe("active");
    expect(t.ff.calls).toHaveLength(0);
  });

  it("clears the lease and retries later on a timeout, a 5xx or an unreadable answer", async () => {
    for (const next of [Object.assign(new Error("t"), { name: "TimeoutError" }), "token-5xx", "template-unreadable"]) {
      const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: [next] } });
      expect(await t.channel.send(message())).toEqual({ ok: false, error: "send_failed" });
      expect(t.mem.row.leaseId).toBeNull();
      expect(t.mem.row.status).toBe("active");
    }
  });

  it("gives channel_not_configured for a center without a login", async () => {
    expect(await setup({ row: "none", script: {} }).channel.send(message())).toEqual({ ok: false, error: "channel_not_configured" });
  });

  it("does not refresh while another worker holds the lease, then uses its token", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TEMPLATE_URL]: ["template-success"] } });
    t.mem.set({ leaseId: "other", leaseUntil: new Date(NOW.getTime() + 30_000) } as never);
    // The other worker finishes while we wait.
    const tokens = createTokenManager({
      store: t.mem.store,
      cipher: t.cipher,
      client: createZaloClient({ appId: "a", appSecret: "s", fetch: t.ff.fetch }),
      now: () => NOW,
      sleep: async () => {
        t.mem.set({
          accessTokenEncrypted: t.enc("fake-access-other", "access"),
          accessTokenExpiresAt: new Date(NOW.getTime() + 3600_000),
          leaseId: null,
          leaseUntil: null,
        } as never);
      },
    });
    const r = await tokens.getAccessToken(T);
    expect(r).toMatchObject({ ok: true, accessToken: "fake-access-other" });
    expect(t.ff.calls).toHaveLength(0);
  });

  it("returns send_failed when the lease is still held after 5 seconds", async () => {
    const t = setup({ row: "expiring", script: {} });
    t.mem.set({ leaseId: "other", leaseUntil: new Date(NOW.getTime() + 30_000) } as never);
    expect(await t.tokens.getAccessToken(T)).toEqual({ ok: false, error: "send_failed" });
    expect(t.ff.calls).toHaveLength(0);
  });

  it("two concurrent senders refresh once", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-ok"], [ZALO_TEMPLATE_URL]: ["template-success", "template-success"] } });
    const [a, b] = await Promise.all([t.channel.send(message()), t.channel.send(message())]);
    expect(a.ok && b.ok).toBe(true);
    expect(t.ff.calls.filter((c) => c.url === ZALO_TOKEN_URL)).toHaveLength(1);
  });

  it("keeps a login alive: refreshes only an active one whose refresh token is over 30 days old", async () => {
    const t = setup({ script: { [ZALO_TOKEN_URL]: ["token-ok"] } });
    expect(await t.tokens.refreshIfStale(T)).toBeNull();
    t.mem.set({ refreshedAt: new Date(NOW.getTime() - 31 * 86_400_000) });
    expect(await t.tokens.refreshIfStale(T)).toMatchObject({ ok: true });
    expect(await t.tokens.refreshIfStale(T)).toBeNull();
    t.mem.set({ refreshedAt: new Date(NOW.getTime() - 40 * 86_400_000), status: "auth_failed" });
    expect(await t.tokens.refreshIfStale(T)).toBeNull();
  });

  it("never puts a token or the secret into a result", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-refresh-refused"] } });
    const r = await t.channel.send(message());
    expect(JSON.stringify(r)).not.toMatch(/fake-(access|refresh|secret)/);
  });
});

describe("review findings of #537", () => {
  it("retries a failed write of the refreshed pair and keeps the new tokens", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-ok"], [ZALO_TEMPLATE_URL]: ["template-success"] } });
    t.mem.raw.storeRefreshed.mockImplementationOnce(async () => {
      throw new Error("connection reset");
    });
    expect((await t.channel.send(message())).ok).toBe(true);
    expect(t.mem.raw.storeRefreshed).toHaveBeenCalledTimes(2);
    expect(t.cipher.decrypt(t.mem.row.refreshTokenEncrypted, credentialAad(T, "zalo", "refresh"))).toBe("fake-refresh-2");
  });

  it("treats a retry that matches no row as done when the row already holds our value (commit answer lost)", async () => {
    const t = setup({ row: "expiring", script: { [ZALO_TOKEN_URL]: ["token-ok"], [ZALO_TEMPLATE_URL]: ["template-success"] } });
    const real = t.mem.raw.storeRefreshed.getMockImplementation()!;
    t.mem.raw.storeRefreshed.mockImplementationOnce(async (...a: Parameters<typeof real>) => {
      await real(...a);
      throw new Error("answer lost");
    });
    expect((await t.channel.send(message())).ok).toBe(true);
    expect(t.cipher.decrypt(t.mem.row.refreshTokenEncrypted, credentialAad(T, "zalo", "refresh"))).toBe("fake-refresh-2");
  });

  it("gives send_failed and logs without a token when every write fails", async () => {
    const lines: string[] = [];
    const t = setup({ row: "expiring", log: (l) => lines.push(l), script: { [ZALO_TOKEN_URL]: ["token-ok"] } });
    t.mem.raw.storeRefreshed.mockImplementation(async () => {
      throw new Error("down fake-refresh-2");
    });
    expect(await t.channel.send(message())).toEqual({ ok: false, error: "send_failed" });
    expect(t.mem.raw.storeRefreshed).toHaveBeenCalledTimes(3);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/fake-(access|refresh|secret)/);
  });

  it("logs Zalo's error number for a send and a refresh, never its text or a token", async () => {
    const lines: string[] = [];
    const t = setup({ log: (l) => lines.push(l), script: { [ZALO_TEMPLATE_URL]: ["template-no-balance"] } });
    await t.channel.send(message());
    const r = setup({ row: "expiring", log: (l) => lines.push(l), script: { [ZALO_TOKEN_URL]: ["token-app-refused"] } });
    await r.channel.send(message());
    expect(lines.some((l) => l.includes("error number -115"))).toBe(true);
    expect(lines.some((l) => l.includes("-14002"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/fake-(access|refresh|secret)|Access token is invalid|balance/i);
  });

  it("refuses redirects on every call", async () => {
    const t = setup({ script: { [ZALO_TEMPLATE_URL]: ["template-success"] } });
    await t.channel.send(message());
    expect(t.ff.fetch.mock.calls[0][1].redirect).toBe("error");
  });

  it("connects an uppercase center id with the lowercase form in the stored value and its authenticated data", async () => {
    const cipher = createCredentialCipher(randomBytes(32).toString("base64"));
    const connect = vi.fn();
    await connectZaloCenter({ tenantId: T.toUpperCase(), accountId: "fake-oa", refreshToken: "fake-refresh-1" }, { cipher, store: { connect } as unknown as CredentialStore });
    expect(connect.mock.calls[0][0]).toBe(T);
    expect(cipher.decrypt(connect.mock.calls[0][1].refreshTokenEncrypted, credentialAad(T, "zalo", "refresh"))).toBe("fake-refresh-1");
  });
});
