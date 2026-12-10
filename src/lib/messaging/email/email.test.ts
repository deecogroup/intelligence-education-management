import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { parseEnv } from "@/lib/env";
import { getEmailChannel } from "./channels";
import { createFakeEmailChannel } from "./fake";
import { isReservedDomain, isSafeSubject, refuseUnsafeAddress } from "./guard";
import { clearEmailOutbox, EMAIL_OUTBOX_MAX_ENTRIES, EMAIL_OUTBOX_TTL_MS, addToEmailOutbox, readEmailOutbox } from "./outbox";
import { classifySmtpError, createSmtpEmailChannel, type SmtpConfig, type SmtpTransport } from "./smtp";
import { passwordResetValidity, renderStaffEmail } from "./template";
import { isPermanentEmailError, type EmailLogEvent } from "./types";

const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: "test-only-hmac-key-0123456789abcdef" };
const smtpEnv = { EMAIL_DRIVER: "smtp", EMAIL_SMTP_HOST: "smtp.provider.test", EMAIL_FROM: "no-reply@yourapp.com" };
const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const mail = { tenantId: TENANT, to: "nhan.vien@gmail.com", subject: "Tiêu đề", text: "Nội dung" };

const config: SmtpConfig = { host: "smtp.provider.test", port: 587, secure: false, requireTls: true, user: "u", password: "p", from: "no-reply@yourapp.com" };

beforeEach(() => clearEmailOutbox());

describe("EMAIL_DRIVER env validation", () => {
  it("defaults to fake in development, test and staging, and to none in production", () => {
    expect(parseEnv({}).EMAIL_DRIVER).toBe("fake");
    expect(parseEnv({ DEPLOY_ENV: "test" }).EMAIL_DRIVER).toBe("fake");
    expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).EMAIL_DRIVER).toBe("fake");
    expect(parseEnv(prod).EMAIL_DRIVER).toBeNull();
  });

  it("refuses fake in production, however production is set", () => {
    expect(() => parseEnv({ ...prod, EMAIL_DRIVER: "fake" })).toThrow(/EMAIL_DRIVER=fake/);
    expect(() => parseEnv({ ...prod, DEPLOY_ENV: "production", EMAIL_DRIVER: "fake" })).toThrow(/DEPLOY_ENV=production/);
    expect(parseEnv({ ...prod, DEPLOY_ENV: "staging", EMAIL_DRIVER: "fake" }).EMAIL_DRIVER).toBe("fake");
  });

  it("rejects unknown drivers", () => {
    expect(() => parseEnv({ EMAIL_DRIVER: "sendgrid" })).toThrow();
    expect(() => parseEnv({ EMAIL_DRIVER: "http" })).toThrow();
  });

  it("accepts smtp in production and development, refuses it on staging", () => {
    expect(parseEnv({ ...prod, ...smtpEnv }).EMAIL_DRIVER).toBe("smtp");
    expect(parseEnv({ ...smtpEnv }).EMAIL_DRIVER).toBe("smtp");
    expect(() => parseEnv({ ...prod, ...smtpEnv, DEPLOY_ENV: "staging" })).toThrow(/staging/);
  });

  it("on test, smtp needs a local host (TLS is otherwise required)", () => {
    expect(() => parseEnv({ ...smtpEnv, DEPLOY_ENV: "test" })).toThrow(/localhost/);
    expect(parseEnv({ ...smtpEnv, EMAIL_SMTP_HOST: "127.0.0.1", DEPLOY_ENV: "test" }).EMAIL_DRIVER).toBe("smtp");
  });

  it("needs the host and sender with smtp, and user and password together", () => {
    expect(() => parseEnv({ ...prod, EMAIL_DRIVER: "smtp", EMAIL_FROM: "a@yourapp.com" })).toThrow(/EMAIL_SMTP_HOST/);
    expect(() => parseEnv({ ...prod, EMAIL_DRIVER: "smtp", EMAIL_SMTP_HOST: "h" })).toThrow(/EMAIL_FROM/);
    expect(() => parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_USER: "u" })).toThrow(/together/);
    expect(() => parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_PASSWORD: "p" })).toThrow(/together/);
    expect(parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_USER: "u", EMAIL_SMTP_PASSWORD: "p" }).EMAIL_SMTP_USER).toBe("u");
  });

  it("derives port and TLS mode, and validates the port", () => {
    expect(parseEnv({ ...prod, ...smtpEnv })).toMatchObject({ EMAIL_SMTP_PORT: 587, EMAIL_SMTP_SECURE: false });
    expect(parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_PORT: "465" })).toMatchObject({ EMAIL_SMTP_PORT: 465, EMAIL_SMTP_SECURE: true });
    expect(parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_SECURE: "on" })).toMatchObject({ EMAIL_SMTP_PORT: 465, EMAIL_SMTP_SECURE: true });
    expect(parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_PORT: "2525", EMAIL_SMTP_SECURE: "on" })).toMatchObject({ EMAIL_SMTP_PORT: 2525, EMAIL_SMTP_SECURE: true });
    expect(() => parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_PORT: "70000" })).toThrow(/port/);
    expect(() => parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_PORT: "abc" })).toThrow(/port/);
    expect(() => parseEnv({ ...prod, ...smtpEnv, EMAIL_SMTP_SECURE: "yes" })).toThrow();
  });
});

describe("driver selection", () => {
  it("returns no channel when email is not configured", () => {
    expect(getEmailChannel(parseEnv(prod))).toBeNull();
  });

  it("selects the fake driver and the smtp driver by EMAIL_DRIVER only", () => {
    expect(getEmailChannel(parseEnv({}))?.name).toBe("fake");
    expect(getEmailChannel(parseEnv({ ...prod, ...smtpEnv }))?.name).toBe("smtp");
  });
});

describe("fake driver and outbox", () => {
  it("keeps the email for /dev/outbox in development and test, per center, newest first", async () => {
    const channel = createFakeEmailChannel(true);
    const r1 = await channel.send(mail);
    await channel.send({ ...mail, subject: "Thứ hai" });
    await channel.send({ ...mail, tenantId: OTHER_TENANT });
    expect(r1).toMatchObject({ ok: true, costVnd: 0 });
    expect(r1.ok && r1.providerMessageId).toMatch(/^fake-email-/);
    const entries = readEmailOutbox(TENANT);
    expect(entries.map((e) => e.subject)).toEqual(["Thứ hai", "Tiêu đề"]);
    expect(entries[1]).toMatchObject({ to: mail.to, text: mail.text });
    expect(readEmailOutbox(OTHER_TENANT)).toHaveLength(1);
  });

  it("discards the email on staging", async () => {
    const r = await createFakeEmailChannel(false).send(mail);
    expect(r.ok).toBe(true);
    expect(readEmailOutbox(TENANT)).toHaveLength(0);
  });

  it("keeps at most 200 entries and one hour", () => {
    const t0 = new Date("2026-12-10T00:00:00Z");
    for (let i = 0; i < EMAIL_OUTBOX_MAX_ENTRIES + 5; i++) addToEmailOutbox({ tenantId: TENANT, to: "a@b.co", subject: `s${i}`, text: "t" }, t0);
    expect(readEmailOutbox(TENANT, t0)).toHaveLength(EMAIL_OUTBOX_MAX_ENTRIES);
    expect(readEmailOutbox(TENANT, new Date(t0.getTime() + EMAIL_OUTBOX_TTL_MS))).toHaveLength(0);
  });
});

describe("address guard", () => {
  it.each(["nhan.vien@gmail.com", "a+b@mail.vn"])("accepts %s", (a) => expect(refuseUnsafeAddress(a)).toBeNull());
  it.each(["", "no-at", "a@b", "a b@c.vn", "a@b.vn\r\nBcc: x@y.vn", "a@b.vn\n", "<a@b.vn>", "a@@b.vn", `${"a".repeat(250)}@b.vn`])(
    "refuses malformed %j",
    (a) => expect(refuseUnsafeAddress(a)).toBe("invalid_address"),
  );
  it.each(["a@example.com", "a@sub.example.org", "a@x.test", "a@x.invalid", "a@localhost", "a@x.localhost"])(
    "refuses generated fake address %s",
    (a) => {
      expect(isReservedDomain(a.split("@")[1]!)).toBe(true);
      expect(refuseUnsafeAddress(a)).toBe(a === "a@localhost" ? "invalid_address" : "fake_address_refused");
    },
  );
  it("accepts only a one-line subject", () => {
    expect(isSafeSubject("Lời mời")).toBe(true);
    expect(isSafeSubject("a\r\nBcc: x")).toBe(false);
    expect(isSafeSubject("")).toBe(false);
  });
});

describe("smtp driver", () => {
  function transport(impl: SmtpTransport["sendMail"]) {
    const sendMail = vi.fn(impl);
    return { sendMail } satisfies SmtpTransport;
  }

  it("hands the message to the transport and returns the provider id", async () => {
    const t = transport(async () => ({ messageId: "<abc@provider.test>" }));
    const r = await createSmtpEmailChannel(config, { transport: t, log: vi.fn() }).send(mail);
    expect(r).toEqual({ ok: true, providerMessageId: "<abc@provider.test>", costVnd: 0 });
    expect(t.sendMail).toHaveBeenCalledWith({ from: config.from, to: mail.to, subject: mail.subject, text: mail.text });
  });

  it("falls back to a generated id when the provider gives none", async () => {
    const r = await createSmtpEmailChannel(config, { transport: transport(async () => ({})), log: vi.fn() }).send(mail);
    expect(r.ok && r.providerMessageId).toMatch(/^smtp-/);
  });

  it("refuses bad, fake and multi-line input before any network call", async () => {
    const t = transport(async () => ({}));
    const channel = createSmtpEmailChannel(config, { transport: t, log: vi.fn() });
    expect(await channel.send({ ...mail, to: "nope" })).toEqual({ ok: false, error: "invalid_address" });
    expect(await channel.send({ ...mail, to: "x@example.com" })).toEqual({ ok: false, error: "fake_address_refused" });
    expect(await channel.send({ ...mail, subject: "a\nb" })).toEqual({ ok: false, error: "rejected" });
    expect(t.sendMail).not.toHaveBeenCalled();
  });

  it("never throws, and logs codes only: no address, subject or body", async () => {
    const log = vi.fn<(e: EmailLogEvent) => void>();
    const secret = `${mail.to} ${mail.text} ${mail.subject}`;
    const t = transport(async () => {
      throw Object.assign(new Error(`550 mailbox ${secret} unavailable`), { responseCode: 550, code: "EENVELOPE" });
    });
    const r = await createSmtpEmailChannel(config, { transport: t, log }).send(mail);
    expect(r).toEqual({ ok: false, error: "rejected" });
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]![0]).toEqual({ event: "email.send_failed", driver: "smtp", error: "rejected", detail: "550" });
    const logged = JSON.stringify(log.mock.calls);
    for (const part of [mail.to, mail.text, mail.subject, "mailbox"]) expect(logged).not.toContain(part);
  });
});

describe("retry classification", () => {
  const err = (props: Record<string, unknown>) => Object.assign(new Error("x"), props);

  it.each([550, 551, 552, 553, 554, 501])("treats SMTP %i as permanent (rejected)", (responseCode) => {
    const c = classifySmtpError(err({ responseCode }));
    expect(c.error).toBe("rejected");
    expect(isPermanentEmailError(c.error)).toBe(true);
  });

  it.each([421, 450, 451, 452])("treats SMTP %i as transient", (responseCode) => {
    const c = classifySmtpError(err({ responseCode }));
    expect(c.error).toBe("send_failed");
    expect(isPermanentEmailError(c.error)).toBe(false);
  });

  it.each([530, 534, 535, 538])("treats operator problems (%i: credentials, TLS policy) as transient", (responseCode) => {
    expect(classifySmtpError(err({ responseCode, code: "EAUTH" })).error).toBe("send_failed");
  });

  it("treats a refused envelope as permanent", () => {
    expect(classifySmtpError(err({ code: "EENVELOPE" })).error).toBe("rejected");
  });

  it.each(["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ECONNREFUSED", "EDNS", "ETLS", "EAUTH", "UNKNOWN"])("treats %s as transient", (code) => {
    expect(classifySmtpError(err({ code })).error).toBe("send_failed");
  });

  it.each([undefined, null, "text", 42, {}])("treats an unrecognised throw (%j) as transient", (thrown) => {
    expect(classifySmtpError(thrown).error).toBe("send_failed");
  });

  it("only the permanent codes stop retries", () => {
    expect(["invalid_address", "fake_address_refused", "rejected", "send_failed"].filter((e) => isPermanentEmailError(e as never))).toEqual([
      "invalid_address",
      "fake_address_refused",
      "rejected",
    ]);
  });
});

describe("staff email templates", () => {
  const link = "https://mau-a.example.com/dat-mat-khau/Xy7mau";

  it("renders the invitation in Vietnamese with the center, link and validity only", () => {
    const e = renderStaffEmail({ locale: "vi", type: "staff_invitation", centerName: " Trung tâm Mẫu A ", link, validity: "7 ngày" });
    expect(e.subject).toBe("Lời mời tham gia Trung tâm Mẫu A");
    expect(e.text).toContain(link);
    expect(e.text).toContain("7 ngày");
    expect(e.text).not.toMatch(/[{}]/);
  });

  it("renders the password reset valid for 60 minutes", () => {
    expect(passwordResetValidity()).toBe("60 phút");
    const e = renderStaffEmail({ locale: "vi", type: "password_reset", centerName: "Trung tâm Mẫu A", link, validity: passwordResetValidity() });
    expect(e.subject).toBe("Đặt lại mật khẩu Trung tâm Mẫu A");
    expect(e.text).toContain("60 phút");
    expect(e.text).toContain(link);
    expect(isSafeSubject(e.subject)).toBe(true);
  });
});
