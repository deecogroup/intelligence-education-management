import { describe, expect, it } from "vitest";
import { DEV_ADMIN_HMAC_KEY, DEV_EMAIL_HMAC_KEY, DEV_OTP_HMAC_KEY, DEV_ROOT_DOMAIN, parseEnv } from "./env";

const HMAC_KEY = "test-only-hmac-key-0123456789abcdef";

describe("parseEnv", () => {
  it("applies defaults", () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe("development");
    expect(env.APP_ROOT_DOMAIN).toBe(DEV_ROOT_DOMAIN);
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it("allows the import wizard (unfinished) only on localhost", () => {
    expect(parseEnv({ FEATURE_IMPORT_WIZARD: "on" }).FEATURE_IMPORT_WIZARD).toBe("on");
    expect(() => parseEnv({ FEATURE_IMPORT_WIZARD: "on", APP_ROOT_DOMAIN: "example.com" })).toThrow();
    // The demo mode (fake tenant, role from a header) was removed with issue #6.
    expect(() => parseEnv({ FEATURE_IMPORT_WIZARD: "demo" })).toThrow(/removed/);
    expect(parseEnv({}).FEATURE_IMPORT_WIZARD).toBe("off");
  });

  it("switches the closure re-plan (#102) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_CLOSURE_REPLAN).toBe("off");
    expect(parseEnv({ FEATURE_CLOSURE_REPLAN: "on" }).FEATURE_CLOSURE_REPLAN).toBe("on");
    expect(() => parseEnv({ FEATURE_CLOSURE_REPLAN: "yes" })).toThrow();
  });

  it("switches the schedule change messages (#139) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_SCHEDULE_MESSAGES).toBe("off");
    expect(parseEnv({ FEATURE_SCHEDULE_MESSAGES: "on" }).FEATURE_SCHEDULE_MESSAGES).toBe("on");
    expect(() => parseEnv({ FEATURE_SCHEDULE_MESSAGES: "yes" })).toThrow();
  });
  it("Zalo linking (#137) is off unless FEATURE_ZALO_LINKING=on", () => {
    expect(parseEnv({}).FEATURE_ZALO_LINKING).toBe("off");
    expect(parseEnv({ FEATURE_ZALO_LINKING: "on" }).FEATURE_ZALO_LINKING).toBe("on");
    expect(() => parseEnv({ FEATURE_ZALO_LINKING: "yes" })).toThrow();
  });

  it("takes a shared phone number as proven only with ZALO_SHARED_PHONE_PROVEN=on", () => {
    expect(parseEnv({}).ZALO_SHARED_PHONE_PROVEN).toBe("off");
    expect(parseEnv({ ZALO_SHARED_PHONE_PROVEN: "on" }).ZALO_SHARED_PHONE_PROVEN).toBe("on");
    expect(() => parseEnv({ ZALO_SHARED_PHONE_PROVEN: "yes" })).toThrow();
  });

  describe("absence messages and the AI provider (#136)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: "x".repeat(32) };

    it("keeps the feature off by default", () => {
      expect(parseEnv({}).FEATURE_ABSENCE_MESSAGES).toBe("off");
      expect(parseEnv({ FEATURE_ABSENCE_MESSAGES: "on" }).FEATURE_ABSENCE_MESSAGES).toBe("on");
      expect(() => parseEnv({ FEATURE_ABSENCE_MESSAGES: "yes" })).toThrow(/FEATURE_ABSENCE_MESSAGES/);
    });

    it("keeps the AI lesson summary (#138) off by default", () => {
      expect(parseEnv({}).FEATURE_LESSON_SUMMARY).toBe("off");
      expect(parseEnv({ FEATURE_LESSON_SUMMARY: "on" }).FEATURE_LESSON_SUMMARY).toBe("on");
      expect(() => parseEnv({ FEATURE_LESSON_SUMMARY: "yes" })).toThrow(/FEATURE_LESSON_SUMMARY/);
    });

    it.each(["development", "test"])("uses the fake provider when unset in %s", (DEPLOY_ENV) => {
      expect(parseEnv({ DEPLOY_ENV }).AI_PROVIDER).toBe("fake");
    });

    it("uses the fake on staging and no provider in production", () => {
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).AI_PROVIDER).toBe("fake");
      expect(parseEnv({ ...prod, DEPLOY_ENV: "production" }).AI_PROVIDER).toBeNull();
      expect(parseEnv(prod).AI_PROVIDER).toBeNull();
    });

    it("refuses to start production with the fake, and knows no other provider", () => {
      expect(() => parseEnv({ ...prod, AI_PROVIDER: "fake" })).toThrow(/AI_PROVIDER/);
      expect(() => parseEnv({ AI_PROVIDER: "someone-else" })).toThrow(/AI_PROVIDER/);
    });
  });

  it("switches the student fields (#172) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_STUDENT_FIELDS).toBe("off");
    expect(parseEnv({ FEATURE_STUDENT_FIELDS: "on" }).FEATURE_STUDENT_FIELDS).toBe("on");
    expect(() => parseEnv({ FEATURE_STUDENT_FIELDS: "yes" })).toThrow();
  });

  it("switches the student move (#144) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_STUDENT_MOVE).toBe("off");
    expect(parseEnv({ FEATURE_STUDENT_MOVE: "on" }).FEATURE_STUDENT_MOVE).toBe("on");
    expect(() => parseEnv({ FEATURE_STUDENT_MOVE: "yes" })).toThrow();
  });

  it("switches the waiting lists (#145) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_WAITING_LISTS).toBe("off");
    expect(parseEnv({ FEATURE_WAITING_LISTS: "on" }).FEATURE_WAITING_LISTS).toBe("on");
    expect(() => parseEnv({ FEATURE_WAITING_LISTS: "yes" })).toThrow();
  });

  it("switches the next-level proposal (#146) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_NEXT_LEVEL).toBe("off");
    expect(parseEnv({ FEATURE_NEXT_LEVEL: "on" }).FEATURE_NEXT_LEVEL).toBe("on");
    expect(() => parseEnv({ FEATURE_NEXT_LEVEL: "yes" })).toThrow();
  });

  it("switches make-up scheduling (#126) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_MAKEUP_SCHEDULING).toBe("off");
    expect(parseEnv({ FEATURE_MAKEUP_SCHEDULING: "on" }).FEATURE_MAKEUP_SCHEDULING).toBe("on");
    expect(() => parseEnv({ FEATURE_MAKEUP_SCHEDULING: "yes" })).toThrow();
  });

  it("switches placement tests (#165) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_PLACEMENT_TESTS).toBe("off");
    expect(parseEnv({ FEATURE_PLACEMENT_TESTS: "on" }).FEATURE_PLACEMENT_TESTS).toBe("on");
    expect(() => parseEnv({ FEATURE_PLACEMENT_TESTS: "yes" })).toThrow();
  });

  it("switches vouchers and gifts (#148) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_VOUCHERS).toBe("off");
    expect(parseEnv({ FEATURE_VOUCHERS: "on" }).FEATURE_VOUCHERS).toBe("on");
    expect(() => parseEnv({ FEATURE_VOUCHERS: "yes" })).toThrow();
  });

  it("switches referrals (#149) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_REFERRALS).toBe("off");
    expect(parseEnv({ FEATURE_REFERRALS: "on" }).FEATURE_REFERRALS).toBe("on");
    expect(() => parseEnv({ FEATURE_REFERRALS: "yes" })).toThrow();
  });

  it("switches manual discounts (#147) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_PROMOTION_REPORTS).toBe("off");
    expect(parseEnv({ FEATURE_PROMOTION_REPORTS: "on" }).FEATURE_PROMOTION_REPORTS).toBe("on");
    expect(() => parseEnv({ FEATURE_PROMOTION_REPORTS: "yes" })).toThrow();
    expect(parseEnv({}).FEATURE_MANUAL_DISCOUNTS).toBe("off");
    expect(parseEnv({ FEATURE_MANUAL_DISCOUNTS: "on" }).FEATURE_MANUAL_DISCOUNTS).toBe("on");
    expect(() => parseEnv({ FEATURE_MANUAL_DISCOUNTS: "yes" })).toThrow();
  });

  it("switches the owner's approvals inbox (#163) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_OWNER_APPROVALS).toBe("off");
    expect(parseEnv({ FEATURE_OWNER_APPROVALS: "on" }).FEATURE_OWNER_APPROVALS).toBe("on");
    expect(() => parseEnv({ FEATURE_OWNER_APPROVALS: "yes" })).toThrow();
  });

  it("switches record merging (#171) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_RECORD_MERGE).toBe("off");
    expect(parseEnv({ FEATURE_RECORD_MERGE: "on" }).FEATURE_RECORD_MERGE).toBe("on");
    expect(() => parseEnv({ FEATURE_RECORD_MERGE: "yes" })).toThrow();
  });

  it("switches the substitute picker (#106) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_SUBSTITUTES).toBe("off");
    expect(parseEnv({ FEATURE_SUBSTITUTES: "on" }).FEATURE_SUBSTITUTES).toBe("on");
    expect(() => parseEnv({ FEATURE_SUBSTITUTES: "yes" })).toThrow();
  });

  it("switches the teacher availability screens (#103) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_TEACHER_AVAILABILITY).toBe("off");
    expect(parseEnv({ FEATURE_TEACHER_AVAILABILITY: "on" }).FEATURE_TEACHER_AVAILABILITY).toBe("on");
    expect(() => parseEnv({ FEATURE_TEACHER_AVAILABILITY: "yes" })).toThrow();
  });

  it("switches the leave request screens (#104) on or off, off by default", () => {
    expect(parseEnv({}).FEATURE_LEAVE_REQUESTS).toBe("off");
    expect(parseEnv({ FEATURE_LEAVE_REQUESTS: "on" }).FEATURE_LEAVE_REQUESTS).toBe("on");
    expect(() => parseEnv({ FEATURE_LEAVE_REQUESTS: "yes" })).toThrow();
  });

  it("rejects an invalid database URL", () => {
    expect(() => parseEnv({ DATABASE_URL: "not a url" })).toThrow();
  });

  it.each(["development", "test"])("keeps the localhost root domain default when NODE_ENV=%s", (NODE_ENV) => {
    expect(parseEnv({ NODE_ENV }).APP_ROOT_DOMAIN).toBe("localhost:3000");
  });

  it.each([undefined, "", "   "])("requires APP_ROOT_DOMAIN in production (%j)", (APP_ROOT_DOMAIN) => {
    expect(() => parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN })).toThrow(/APP_ROOT_DOMAIN/);
  });

  it("uses the configured root domain in production", () => {
    expect(
      parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY }).APP_ROOT_DOMAIN,
    ).toBe("yourapp.com");
  });

  it("requires TRUSTED_PROXY_HOPS explicitly in production", () => {
    expect(() => parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com" })).toThrow(/TRUSTED_PROXY_HOPS/);
    expect(parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "0", AUTH_EMAIL_HMAC_KEY: HMAC_KEY }).TRUSTED_PROXY_HOPS).toBe(0);
    expect(parseEnv({ NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY }).TRUSTED_PROXY_HOPS).toBe(1);
  });

  it.each(["development", "test"])("defaults TRUSTED_PROXY_HOPS to 0 when NODE_ENV=%s", (NODE_ENV) => {
    expect(parseEnv({ NODE_ENV }).TRUSTED_PROXY_HOPS).toBe(0);
  });

  it("defaults TRUSTED_PROXY_HOPS to 0 and accepts small integers only", () => {
    expect(parseEnv({}).TRUSTED_PROXY_HOPS).toBe(0);
    expect(parseEnv({ TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY }).TRUSTED_PROXY_HOPS).toBe(1);
    for (const bad of ["-1", "1.5", "6", "abc", "", "1e0", "0x1"]) {
      expect(() => parseEnv({ TRUSTED_PROXY_HOPS: bad }), bad).toThrow();
    }
  });

  describe("sign-in settings (#5)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1" };

    it("requires AUTH_EMAIL_HMAC_KEY in production, at least 32 characters", () => {
      expect(() => parseEnv(prod)).toThrow(/AUTH_EMAIL_HMAC_KEY/);
      expect(() => parseEnv({ ...prod, AUTH_EMAIL_HMAC_KEY: "short" })).toThrow(/AUTH_EMAIL_HMAC_KEY/);
      expect(parseEnv({ ...prod, AUTH_EMAIL_HMAC_KEY: HMAC_KEY }).AUTH_EMAIL_HMAC_KEY).toBe(HMAC_KEY);
    });

    it("uses the public development key outside production", () => {
      expect(parseEnv({}).AUTH_EMAIL_HMAC_KEY).toBe(DEV_EMAIL_HMAC_KEY);
      expect(parseEnv({ NODE_ENV: "test" }).AUTH_EMAIL_HMAC_KEY).toBe(DEV_EMAIL_HMAC_KEY);
    });

    it("defaults to 5 failures per IP and per email in 15 minutes", () => {
      const e = parseEnv({});
      expect([e.AUTH_MAX_FAILURES_PER_IP, e.AUTH_MAX_FAILURES_PER_EMAIL, e.AUTH_FAILURE_WINDOW_MINUTES]).toEqual([5, 5, 15]);
      const custom = parseEnv({ AUTH_MAX_FAILURES_PER_IP: "20", AUTH_MAX_FAILURES_PER_EMAIL: "3", AUTH_FAILURE_WINDOW_MINUTES: "30" });
      expect([custom.AUTH_MAX_FAILURES_PER_IP, custom.AUTH_MAX_FAILURES_PER_EMAIL, custom.AUTH_FAILURE_WINDOW_MINUTES]).toEqual([20, 3, 30]);
    });

    it("defaults to 5 password reset requests per email and per IP in 60 minutes (#179)", () => {
      const e = parseEnv({});
      expect([e.PASSWORD_RESET_MAX_PER_EMAIL, e.PASSWORD_RESET_MAX_PER_IP, e.PASSWORD_RESET_WINDOW_MINUTES]).toEqual([5, 5, 60]);
      const c = parseEnv({ PASSWORD_RESET_MAX_PER_EMAIL: "3", PASSWORD_RESET_MAX_PER_IP: "1000", PASSWORD_RESET_WINDOW_MINUTES: "1440" });
      expect([c.PASSWORD_RESET_MAX_PER_EMAIL, c.PASSWORD_RESET_MAX_PER_IP, c.PASSWORD_RESET_WINDOW_MINUTES]).toEqual([3, 1000, 1440]);
    });

    it.each([["PASSWORD_RESET_MAX_PER_EMAIL", "1001"], ["PASSWORD_RESET_MAX_PER_IP", "0"], ["PASSWORD_RESET_WINDOW_MINUTES", "1441"], ["PASSWORD_RESET_WINDOW_MINUTES", "abc"]])(
      "rejects %s=%j (outside the database's bounds)",
      (name, bad) => {
        expect(() => parseEnv({ [name]: bad })).toThrow();
      },
    );

    it.each(["0", "-1", "1.5", "abc", "", "10000"])("rejects rate-limit value %j", (bad) => {
      expect(() => parseEnv({ AUTH_MAX_FAILURES_PER_IP: bad })).toThrow();
      expect(() => parseEnv({ AUTH_FAILURE_WINDOW_MINUTES: bad })).toThrow();
    });

    it("allows the insecure development cookie only outside production, on localhost", () => {
      expect(parseEnv({}).AUTH_INSECURE_DEV_COOKIE).toBe(false);
      expect(parseEnv({ AUTH_INSECURE_DEV_COOKIE: "1" }).AUTH_INSECURE_DEV_COOKIE).toBe(true);
      expect(() => parseEnv({ ...prod, AUTH_EMAIL_HMAC_KEY: HMAC_KEY, AUTH_INSECURE_DEV_COOKIE: "1" })).toThrow(
        /AUTH_INSECURE_DEV_COOKIE/,
      );
      expect(() =>
        parseEnv({ ...prod, APP_ROOT_DOMAIN: "localhost:3000", AUTH_EMAIL_HMAC_KEY: HMAC_KEY, AUTH_INSECURE_DEV_COOKIE: "1" }),
      ).toThrow(/AUTH_INSECURE_DEV_COOKIE/);
      expect(() => parseEnv({ APP_ROOT_DOMAIN: "staging.example.com", AUTH_INSECURE_DEV_COOKIE: "1" })).toThrow(
        /AUTH_INSECURE_DEV_COOKIE/,
      );
      expect(() => parseEnv({ AUTH_INSECURE_DEV_COOKIE: "true" })).toThrow();
    });
  });

  describe("DEPLOY_ENV and OTP_CHANNEL (ADR 0009)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY };

    it("defaults DEPLOY_ENV from NODE_ENV, failing safe to production", () => {
      expect(parseEnv({}).DEPLOY_ENV).toBe("development");
      expect(parseEnv({ NODE_ENV: "test" }).DEPLOY_ENV).toBe("development");
      expect(parseEnv(prod).DEPLOY_ENV).toBe("production");
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).DEPLOY_ENV).toBe("staging");
    });

    it.each(["development", "test"])("allows DEPLOY_ENV=%s only on localhost", (DEPLOY_ENV) => {
      expect(parseEnv({ DEPLOY_ENV }).DEPLOY_ENV).toBe(DEPLOY_ENV);
      expect(parseEnv({ ...prod, APP_ROOT_DOMAIN: "localhost:3000", DEPLOY_ENV }).DEPLOY_ENV).toBe(DEPLOY_ENV);
      expect(() => parseEnv({ ...prod, DEPLOY_ENV })).toThrow(/DEPLOY_ENV/);
    });

    it("rejects unknown DEPLOY_ENV and OTP_CHANNEL values", () => {
      expect(() => parseEnv({ DEPLOY_ENV: "prod" })).toThrow();
      expect(() => parseEnv({ OTP_CHANNEL: "email" })).toThrow();
    });

    it("uses the fake channel by default in development and test", () => {
      expect(parseEnv({}).OTP_CHANNEL).toBe("fake");
      expect(parseEnv({ DEPLOY_ENV: "test" }).OTP_CHANNEL).toBe("fake");
    });

    it("disables one-time codes on staging and production unless a channel is set", () => {
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).OTP_CHANNEL).toBeNull();
      expect(parseEnv(prod).OTP_CHANNEL).toBeNull();
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging", OTP_CHANNEL: "fake", OTP_HMAC_KEY: "x".repeat(32) }).OTP_CHANNEL).toBe("fake");
    });

    it("refuses the fake channel in production, naming the variable", () => {
      expect(() => parseEnv({ ...prod, OTP_CHANNEL: "fake" })).toThrow(/OTP_CHANNEL=fake/);
      expect(() => parseEnv({ ...prod, DEPLOY_ENV: "production", OTP_CHANNEL: "fake" })).toThrow(/DEPLOY_ENV=production/);
    });

    it.each(["sms", "zalo"])("refuses OTP_CHANNEL=%s until it is implemented", (OTP_CHANNEL) => {
      expect(() => parseEnv({ OTP_CHANNEL })).toThrow(/not implemented/);
      expect(() => parseEnv({ ...prod, OTP_CHANNEL })).toThrow(/not implemented/);
    });
  });

  describe("ZALO_WEBHOOK_SECRET (#135, ADR 0028 §2)", () => {
    const secret = "fake-webhook-secret-0001";

    it("needs ZALO_APP_ID and nothing else of the Zalo group", () => {
      expect(parseEnv({ ZALO_APP_ID: "fake-app", ZALO_WEBHOOK_SECRET: secret }).ZALO_WEBHOOK_SECRET).toBe(secret);
      expect(parseEnv({ ZALO_APP_ID: "fake-app" }).ZALO_WEBHOOK_SECRET).toBeUndefined();
      expect(() => parseEnv({ ZALO_WEBHOOK_SECRET: secret })).toThrow(/ZALO_APP_ID/);
    });

    it("must have at least 16 characters", () => {
      expect(() => parseEnv({ ZALO_APP_ID: "fake-app", ZALO_WEBHOOK_SECRET: "x".repeat(15) })).toThrow(/ZALO_WEBHOOK_SECRET/);
    });
  });

  describe("MESSAGE_CHANNEL (#80)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY };

    it("uses the fake channel everywhere but production, where no channel is configured", () => {
      expect(parseEnv({}).MESSAGE_CHANNEL).toBe("fake");
      expect(parseEnv({ DEPLOY_ENV: "test" }).MESSAGE_CHANNEL).toBe("fake");
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).MESSAGE_CHANNEL).toBe("fake");
      expect(parseEnv(prod).MESSAGE_CHANNEL).toBeNull();
    });

    it("refuses the fake channel in production and unknown values", () => {
      expect(() => parseEnv({ ...prod, MESSAGE_CHANNEL: "fake" })).toThrow(/MESSAGE_CHANNEL=fake/);
      expect(() => parseEnv({ MESSAGE_CHANNEL: "sms" })).toThrow();
    });
  });

  describe("MESSAGE_CHANNEL=zalo (#81, ADR 0020 §1)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY };
    const key = Buffer.alloc(32, 9).toString("base64");
    const all = { ZALO_APP_ID: "fake-app", ZALO_APP_SECRET: "fake-secret", CHANNEL_CREDENTIAL_KEY: key };

    it("accepts none of the settings (disabled), or all of them", () => {
      expect(parseEnv({ MESSAGE_CHANNEL: "zalo" }).MESSAGE_CHANNEL).toBe("zalo");
      expect(parseEnv({ ...prod, MESSAGE_CHANNEL: "zalo" }).MESSAGE_CHANNEL).toBe("zalo");
      expect(parseEnv({ MESSAGE_CHANNEL: "zalo", ...all, CHANNEL_CREDENTIAL_KEY_PREVIOUS: key }).ZALO_APP_ID).toBe("fake-app");
    });

    it("refuses some of the settings, naming the missing variable and never a value", () => {
      for (const missing of ["ZALO_APP_ID", "ZALO_APP_SECRET", "CHANNEL_CREDENTIAL_KEY"] as const) {
        const partial: Record<string, string> = { MESSAGE_CHANNEL: "zalo", ...all };
        delete partial[missing];
        let message = "";
        try {
          parseEnv(partial);
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message).toContain(missing);
        expect(message).not.toContain("fake-secret");
        expect(message).not.toContain(key);
      }
    });

    it("refuses a key that is not 32 bytes of base64, naming the variable and never its value", () => {
      const short = Buffer.alloc(16, 1).toString("base64");
      for (const name of ["CHANNEL_CREDENTIAL_KEY", "CHANNEL_CREDENTIAL_KEY_PREVIOUS"] as const) {
        let message = "";
        try {
          parseEnv({ MESSAGE_CHANNEL: "zalo", ...all, [name]: short });
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message).toContain(name);
        expect(message).not.toContain(short);
      }
    });

    it("does not look at the settings while another channel is selected", () => {
      expect(parseEnv({ ZALO_APP_ID: "fake-app" }).MESSAGE_CHANNEL).toBe("fake");
    });
  });

  describe("portal one-time code settings (#43)", () => {
    const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY };
    const OTP_KEY = "test-only-otp-hmac-key-0123456789abcdef";

    it("uses the public development key in development and test only", () => {
      expect(parseEnv({}).OTP_HMAC_KEY).toBe(DEV_OTP_HMAC_KEY);
      expect(parseEnv({ DEPLOY_ENV: "test" }).OTP_HMAC_KEY).toBe(DEV_OTP_HMAC_KEY);
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging" }).OTP_HMAC_KEY).toBeNull();
    });

    it("requires OTP_HMAC_KEY when codes are enabled on staging", () => {
      expect(() => parseEnv({ ...prod, DEPLOY_ENV: "staging", OTP_CHANNEL: "fake" })).toThrow(/OTP_HMAC_KEY/);
      expect(parseEnv({ ...prod, DEPLOY_ENV: "staging", OTP_CHANNEL: "fake", OTP_HMAC_KEY: OTP_KEY }).OTP_HMAC_KEY).toBe(OTP_KEY);
      expect(() => parseEnv({ OTP_HMAC_KEY: "short" })).toThrow(/OTP_HMAC_KEY/);
    });

    it("defaults the send limits to 3 per phone and 10 per IP in 15 minutes, 10 per phone a day", () => {
      const e = parseEnv({});
      expect([e.OTP_MAX_PER_PHONE, e.OTP_MAX_PER_IP, e.OTP_WINDOW_MINUTES, e.OTP_MAX_PER_PHONE_PER_DAY]).toEqual([3, 10, 15, 10]);
      expect(e.OTP_MAX_CHECK_FAILURES_PER_IP).toBe(20);
      expect(() => parseEnv({ OTP_MAX_PER_PHONE: "0" })).toThrow();
    });
  });

  describe("monitoring (#183)", () => {
    it("works with nothing set: log drivers, thresholds 20 / 60 / 15, metrics off", () => {
      const e = parseEnv({});
      expect([e.ERROR_REPORTER, e.ALERT_CHANNEL]).toEqual(["log", "log"]);
      expect([e.ALERT_FAILED_MESSAGES_THRESHOLD, e.ALERT_FAILED_MESSAGES_WINDOW_MINUTES, e.ALERT_QUEUE_BACKLOG_MINUTES]).toEqual([20, 60, 15]);
      expect(e.METRICS_TOKEN).toBeUndefined();
      expect(e.WORKER_HEALTH_MAX_AGE_SECONDS).toBe(180);
    });

    it("needs a URL for a webhook driver, and https", () => {
      expect(() => parseEnv({ ERROR_REPORTER: "webhook" })).toThrow(/ERROR_REPORTER_URL/);
      expect(() => parseEnv({ ALERT_CHANNEL: "webhook" })).toThrow(/ALERT_WEBHOOK_URL/);
      expect(() => parseEnv({ ALERT_CHANNEL: "webhook", ALERT_WEBHOOK_URL: "http://hooks.example.test/x" })).toThrow(/https/);
      expect(parseEnv({ ALERT_CHANNEL: "webhook", ALERT_WEBHOOK_URL: "https://hooks.example.test/x" }).ALERT_CHANNEL).toBe("webhook");
      expect(parseEnv({ ERROR_REPORTER: "webhook", ERROR_REPORTER_URL: "http://localhost:9999/x" }).ERROR_REPORTER).toBe("webhook");
      expect(() => parseEnv({ ERROR_REPORTER: "sentry" })).toThrow();
    });

    it("refuses a plain-http webhook outside development and test", () => {
      const prod = { NODE_ENV: "production", APP_ROOT_DOMAIN: "yourapp.com", TRUSTED_PROXY_HOPS: "1", AUTH_EMAIL_HMAC_KEY: HMAC_KEY };
      for (const DEPLOY_ENV of ["staging", "production"]) {
        expect(() => parseEnv({ ...prod, DEPLOY_ENV, ERROR_REPORTER: "webhook", ERROR_REPORTER_URL: "http://localhost:9999/x" })).toThrow(/https/);
        expect(() => parseEnv({ ...prod, DEPLOY_ENV, ALERT_CHANNEL: "webhook", ALERT_WEBHOOK_URL: "http://127.0.0.1/x" })).toThrow(/https/);
      }
    });

    it("requires a long metrics token", () => {
      expect(() => parseEnv({ METRICS_TOKEN: "short" })).toThrow(/32/);
      expect(parseEnv({ METRICS_TOKEN: "x".repeat(32) }).METRICS_TOKEN).toHaveLength(32);
    });
  });
});

describe("platform support access settings (#185, ADR 0027 §9)", () => {
  const TOTP = Buffer.alloc(32, 7).toString("base64");
  const admin = {
    FEATURE_SUPPORT_ACCESS: "on",
    ADMIN_HOST: "on",
    DATABASE_SUPPORT_URL: "postgres://iem_support:x@localhost:5432/iem",
    ADMIN_TOTP_KEY: TOTP,
    DEPLOY_ENV: "test",
  };

  it("is off by default, and development and test have a built-in HMAC key", () => {
    const e = parseEnv({ DEPLOY_ENV: "test" });
    expect([e.FEATURE_SUPPORT_ACCESS, e.ADMIN_HOST]).toEqual(["off", "off"]);
    expect(parseEnv(admin).ADMIN_HMAC_KEY).toHaveLength(DEV_ADMIN_HMAC_KEY.length);
  });

  it("refuses ADMIN_HOST=on without the flag or a secret", () => {
    expect(() => parseEnv({ ...admin, FEATURE_SUPPORT_ACCESS: "off" })).toThrow(/FEATURE_SUPPORT_ACCESS/);
    for (const name of ["DATABASE_SUPPORT_URL", "ADMIN_TOTP_KEY"]) expect(() => parseEnv({ ...admin, [name]: undefined }), name).toThrow(name);
    expect(() => parseEnv({ ...admin, ADMIN_TOTP_KEY: "short" })).toThrow(/ADMIN_TOTP_KEY/);
    expect(() => parseEnv({ ...admin, ADMIN_HMAC_KEY: "short" })).toThrow(/ADMIN_HMAC_KEY/);
  });

  it("on staging and production needs the HMAC key and the client's address", () => {
    const real = { ...admin, DEPLOY_ENV: "staging", APP_ROOT_DOMAIN: "example.com", ADMIN_HMAC_KEY: "a".repeat(32), TRUSTED_PROXY_HOPS: "1" };
    expect(parseEnv(real).ADMIN_HOST).toBe("on");
    for (const DEPLOY_ENV of ["staging", "production"]) {
      expect(() => parseEnv({ ...real, DEPLOY_ENV, ADMIN_HMAC_KEY: undefined })).toThrow(/ADMIN_HMAC_KEY/);
      expect(() => parseEnv({ ...real, DEPLOY_ENV, TRUSTED_PROXY_HOPS: "0" })).toThrow(/TRUSTED_PROXY_HOPS/);
      expect(() => parseEnv({ ...real, DEPLOY_ENV, ADMIN_HMAC_KEY: DEV_ADMIN_HMAC_KEY })).toThrow(/ADMIN_HMAC_KEY/);
      expect(() => parseEnv({ ...real, DEPLOY_ENV, AUTH_EMAIL_HMAC_KEY: real.ADMIN_HMAC_KEY })).toThrow(/ADMIN_HMAC_KEY/);
    }
  });
});
