import { z } from "zod";

// All configuration comes from environment variables (portability rule).
// Add each new variable here and in .env.example.
//
// Validated lazily on first use (request time or server start), never at import time, so
// `next build` does not need runtime-only variables.

/** Local development default. Never used in production: there it must be set explicitly. */
export const DEV_ROOT_DOMAIN = "localhost:3000";

export const DEPLOY_ENVS = ["development", "test", "staging", "production"] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/** Values of OTP_CHANNEL. Only `fake` is implemented (#42); see ADR 0009 §2. */
export const OTP_CHANNELS = ["fake", "sms", "zalo"] as const;
const IMPLEMENTED_OTP_CHANNELS: ReadonlySet<string> = new Set(["fake"]);

/**
 * Values of MESSAGE_CHANNEL: how the queue worker delivers family messages (#80). Only `fake`
 * exists until the Zalo and SMS stories: it delivers nothing and keeps the rendered text on the
 * message row for /dev/outbox.
 */
export const MESSAGE_CHANNEL_VALUES = ["fake"] as const;

/** Values of EMAIL_DRIVER (issue #178): how staff emails are delivered. The provider is not decided. */
export const EMAIL_DRIVER_VALUES = ["fake", "smtp"] as const;

/**
 * Public development key for the email HMAC. Never used in production (parseEnv requires
 * AUTH_EMAIL_HMAC_KEY there). Rate-limit rows made with it reveal nothing a guess could not.
 */
export const DEV_EMAIL_HMAC_KEY = "iem-development-only-email-hmac-key-not-secret";

/**
 * Public development key for portal one-time code hashes (ADR 0010). Used only in development
 * and test deployments; staging and production need OTP_HMAC_KEY whenever codes are enabled.
 */
export const DEV_OTP_HMAC_KEY = "iem-development-only-otp-hmac-key-not-secret";

/** A positive integer from a string variable, with a default. */
const positiveInt = (fallback: number) =>
  z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{0,3}$/, "must be an integer from 1 to 9999")
    .transform(Number)
    .optional()
    .transform((v) => v ?? fallback);

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    // App role (iem_app): row-level security applies. Used by the web app and tests.
    DATABASE_URL: z.string().url().optional(),
    // Migration owner role (iem_owner): used only by db:migrate, db:rollback and db:seed.
    DATABASE_OWNER_URL: z.string().url().optional(),
    // Root domain that center subdomains hang off, e.g. `yourapp.com`. Required in production.
    APP_ROOT_DOMAIN: z.string().trim().min(1).optional(),
    // Import wizard (#11, #27): unfinished feature, "on" or "off". The wizard runs as the
    // signed-in user with the role × branch checks (#6); the old "demo" mode (fake tenant,
    // x-demo-role header) is gone. Jobs and mappings are in the database and files go through
    // the storage adapter (#57), but parseEnv still refuses "on" unless the root domain is
    // localhost: the wizard is unfinished, there is no cloud blob adapter yet (0001), and real
    // customer files may only be uploaded on a local machine.
    FEATURE_IMPORT_WIZARD: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(
        z.enum(["off", "on"], {
          error: (issue) =>
            issue.input === "demo"
              ? "FEATURE_IMPORT_WIZARD=demo was removed (issue #6): use on, with a seeded sign-in"
              : "FEATURE_IMPORT_WIZARD must be on or off",
        }),
      ),
    // Portal consent screen (#45): "on" shows parents the consent screen before any child data
    // when a child has no granted portal consent. Off by default until the legal check on the
    // wording (defaults row 27); the wording is a placeholder (docs/content/portal-consent.md).
    FEATURE_PORTAL_CONSENT: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_PORTAL_CONSENT must be on or off" })),
    // One-off session changes (#101): move, cancel or add a session from the class detail. Off by
    // default until the story is done and the owner has agreed row 242 of the defaults register.
    FEATURE_SESSION_CHANGES: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_SESSION_CHANGES must be on or off" })),
    // Teacher weekly availability screens (#103): "on" shows the editor and the week grid. Off by
    // default until the pilot center has agreed the wording; the service and the database rules are
    // always in place.
    FEATURE_TEACHER_AVAILABILITY: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_TEACHER_AVAILABILITY must be on or off" })),
    // Teacher leave requests and in-app notifications (#104): "on" shows the leave form, "My leave" and the
    // notification bell. Off by default; the service and the database rules are always in place.
    FEATURE_LEAVE_REQUESTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_LEAVE_REQUESTS must be on or off" })),
    // Private file storage (src/lib/storage): absolute path of a directory (a mounted volume in
    // containers). Unset = in memory, lost on restart; refused in production.
    FILE_STORAGE_DIR: z.string().trim().min(1).optional(),
    // Number of reverse proxies in front of the app that append to X-Forwarded-For (0004-auth).
    // 0 = no trusted proxy: the client IP is unknown and recorded as null (local development).
    // Expected 1 behind Azure Container Apps ingress (verify on staging). Set it exactly: too high lets clients choose
    // their own IP (spoofing the audit log and rate limits), too low records a proxy's IP.
    // Required when NODE_ENV=production (no silent default there); 0 elsewhere.
    TRUSTED_PROXY_HOPS: z
      .string()
      .trim()
      .regex(/^[0-5]$/, "TRUSTED_PROXY_HOPS must be an integer from 0 to 5")
      .transform(Number)
      .optional(),
    // Which deployment this is (ADR 0009 §1). NODE_ENV cannot tell: Playwright and staging both
    // run a production build. Default: production when NODE_ENV=production (fail-safe), else
    // development. development and test are refused unless the root domain is localhost.
    // Code that asks "is this a real deployment?" reads DEPLOY_ENV, never NODE_ENV.
    DEPLOY_ENV: z.enum(DEPLOY_ENVS).optional(),
    // Channel for portal one-time codes (ADR 0009 §2, #42): fake | sms | zalo. Unset means fake
    // in development and test, and codes disabled on staging and production. fake is refused
    // in production; sms and zalo are not implemented yet.
    OTP_CHANNEL: z.enum(OTP_CHANNELS).optional(),
    // How the message queue worker delivers family messages (#80, ADR 0011): fake only until
    // the Zalo and SMS stories. Unset means fake in development, test and staging (nothing ever
    // reaches a real person from staging) and no channel in production, where the worker then
    // records `channel_not_configured`. fake is refused in production.
    MESSAGE_CHANNEL: z.enum(MESSAGE_CHANNEL_VALUES).optional(),
    // Staff email channel (#178). Unset means fake in development, test and staging (kept for
    // /dev/outbox in development and test only, nothing is ever sent) and no driver in
    // production, where sending records `channel_not_configured`. fake is refused in production;
    // smtp is refused on staging (nothing reaches real people from there) and needs the host and
    // sender. The password comes from the secret store.
    EMAIL_DRIVER: z.enum(EMAIL_DRIVER_VALUES).optional(),
    // Sender: `no-reply@yourapp.com` or `Name <no-reply@yourapp.com>`. Required with smtp.
    EMAIL_FROM: z.string().trim().min(3).max(200).optional(),
    EMAIL_SMTP_HOST: z.string().trim().min(1).optional(),
    EMAIL_SMTP_PORT: z
      .string()
      .trim()
      .regex(/^[1-9][0-9]{0,4}$/, "EMAIL_SMTP_PORT must be a port number")
      .transform(Number)
      .refine((n) => n <= 65535, "EMAIL_SMTP_PORT must be a port number")
      .optional(),
    // "on" = implicit TLS from the first byte (usually port 465); "off" = STARTTLS, required
    // (usually 587). Default: on for port 465, else off. Plain text is never used.
    EMAIL_SMTP_SECURE: z.enum(["on", "off"]).optional(),
    EMAIL_SMTP_USER: z.string().trim().min(1).optional(),
    EMAIL_SMTP_PASSWORD: z.string().min(1).optional(),
    // Sign-in (#5, 0004-auth §4). Key for HMAC-SHA256 of the normalised email in login_attempt
    // (rate limiting without storing emails). At least 32 characters, random, from the secret
    // store. Required when NODE_ENV=production; elsewhere a fixed, public development key is used.
    // Changing it resets per-email rate-limit counts (old rows no longer match); nothing else.
    AUTH_EMAIL_HMAC_KEY: z.string().min(32, "AUTH_EMAIL_HMAC_KEY must be at least 32 characters").optional(),
    // Failed sign-ins allowed per IP address, and per email, within one center during the
    // window; the next attempt is refused until older failures leave the window.
    AUTH_MAX_FAILURES_PER_IP: positiveInt(5),
    AUTH_MAX_FAILURES_PER_EMAIL: positiveInt(5),
    AUTH_FAILURE_WINDOW_MINUTES: positiveInt(15),
    // Development only: "1" names the session cookie `iem_session` without the `__Host-`
    // prefix and without `Secure`, for browsers that refuse Secure cookies on
    // http://<center>.localhost (Safari). Refused when NODE_ENV=production or the root domain is
    // not localhost. Chromium and Firefox do not need it.
    AUTH_INSECURE_DEV_COOKIE: z.enum(["0", "1"]).default("0"),
    // Portal sign-in (#43, ADR 0010). Key for HMAC-SHA256 of one-time codes: at least 32
    // random characters from the secret store. Required on staging and production when
    // OTP_CHANNEL is set; development and test use a public key.
    OTP_HMAC_KEY: z.string().min(32, "OTP_HMAC_KEY must be at least 32 characters").optional(),
    // Codes per phone and per IP within the window (minutes), and per phone in 24 hours.
    OTP_MAX_PER_PHONE: positiveInt(3),
    OTP_MAX_PER_IP: positiveInt(10),
    OTP_WINDOW_MINUTES: positiveInt(15),
    OTP_MAX_CHECK_FAILURES_PER_IP: positiveInt(20),
    OTP_MAX_PER_PHONE_PER_DAY: positiveInt(10),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production" && !value.APP_ROOT_DOMAIN) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_ROOT_DOMAIN"],
        message: "APP_ROOT_DOMAIN is required when NODE_ENV=production",
      });
    }
    if (value.NODE_ENV === "production" && value.TRUSTED_PROXY_HOPS === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXY_HOPS"],
        message: "TRUSTED_PROXY_HOPS is required when NODE_ENV=production (0 if no reverse proxy)",
      });
    }
    if (value.NODE_ENV === "production" && !value.AUTH_EMAIL_HMAC_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_EMAIL_HMAC_KEY"],
        message: "AUTH_EMAIL_HMAC_KEY is required when NODE_ENV=production",
      });
    }
    if (value.NODE_ENV === "production" && value.AUTH_INSECURE_DEV_COOKIE === "1") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_INSECURE_DEV_COOKIE"],
        message: "AUTH_INSECURE_DEV_COOKIE is never allowed when NODE_ENV=production",
      });
    }
  })
  .transform((value) => {
    const DEPLOY_ENV = value.DEPLOY_ENV ?? (value.NODE_ENV === "production" ? "production" : "development");
    const devLike = DEPLOY_ENV === "development" || DEPLOY_ENV === "test";
    return {
      ...value,
      DEPLOY_ENV,
      /** null = one-time codes disabled (sending returns channel_not_configured). */
      OTP_CHANNEL: value.OTP_CHANNEL ?? (devLike ? ("fake" as const) : null),
      APP_ROOT_DOMAIN: value.APP_ROOT_DOMAIN ?? DEV_ROOT_DOMAIN,
      TRUSTED_PROXY_HOPS: value.TRUSTED_PROXY_HOPS ?? 0,
      AUTH_EMAIL_HMAC_KEY: value.AUTH_EMAIL_HMAC_KEY ?? DEV_EMAIL_HMAC_KEY,
      AUTH_INSECURE_DEV_COOKIE: value.AUTH_INSECURE_DEV_COOKIE === "1",
      /** null = no delivery channel (production until Zalo/SMS exist): messages fail `channel_not_configured`. */
      MESSAGE_CHANNEL: value.MESSAGE_CHANNEL ?? (DEPLOY_ENV === "production" ? null : ("fake" as const)),
      /** null = email not configured (production without a driver). */
      EMAIL_DRIVER: value.EMAIL_DRIVER ?? (DEPLOY_ENV === "production" ? null : ("fake" as const)),
      EMAIL_SMTP_PORT: value.EMAIL_SMTP_PORT ?? (value.EMAIL_SMTP_SECURE === "on" ? 465 : 587),
      EMAIL_SMTP_SECURE: (value.EMAIL_SMTP_SECURE ?? ((value.EMAIL_SMTP_PORT ?? 587) === 465 ? "on" : "off")) === "on",
      /** null only where codes are disabled (staging/production without OTP_CHANNEL). */
      OTP_HMAC_KEY: value.OTP_HMAC_KEY ?? (devLike ? DEV_OTP_HMAC_KEY : null),
    };
  });

export type Env = z.infer<typeof schema>;

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.parse(source);
  // The import wizard is unfinished and real customer files stay on local machines: localhost only.
  if (parsed.FEATURE_IMPORT_WIZARD === "on" && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error("FEATURE_IMPORT_WIZARD=on is only allowed when APP_ROOT_DOMAIN is localhost");
  }
  // The insecure cookie has no __Host- prefix and no Secure flag: a local machine only.
  if (parsed.AUTH_INSECURE_DEV_COOKIE && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error("AUTH_INSECURE_DEV_COOKIE=1 is only allowed when APP_ROOT_DOMAIN is localhost");
  }
  // Dev-only pages (the fake outbox) open in development and test: never on a real host.
  if (isDevLike(parsed) && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error(`DEPLOY_ENV=${parsed.DEPLOY_ENV} is only allowed when APP_ROOT_DOMAIN is localhost`);
  }
  if (parsed.OTP_CHANNEL === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "OTP_CHANNEL=fake is not allowed when DEPLOY_ENV=production: one-time codes would never reach anyone. " +
        "Set OTP_CHANNEL to a real channel, or leave it unset to disable one-time codes.",
    );
  }
  if (parsed.MESSAGE_CHANNEL === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "MESSAGE_CHANNEL=fake is not allowed when DEPLOY_ENV=production: family messages would never reach anyone. " +
        "Leave it unset until a real channel exists.",
    );
  }
  if (parsed.EMAIL_DRIVER === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "EMAIL_DRIVER=fake is not allowed when DEPLOY_ENV=production: staff emails would never reach anyone. " +
        "Set EMAIL_DRIVER=smtp, or leave it unset until a provider is chosen.",
    );
  }
  if (parsed.EMAIL_DRIVER === "smtp" && parsed.DEPLOY_ENV === "staging") {
    throw new Error("EMAIL_DRIVER=smtp is not allowed when DEPLOY_ENV=staging: nothing is sent to real people from staging. Use fake.");
  }
  if (parsed.EMAIL_DRIVER === "smtp") {
    if (!parsed.EMAIL_SMTP_HOST) throw new Error("EMAIL_SMTP_HOST is required when EMAIL_DRIVER=smtp");
    if (!parsed.EMAIL_FROM) throw new Error("EMAIL_FROM is required when EMAIL_DRIVER=smtp");
    if (!parsed.EMAIL_SMTP_USER !== !parsed.EMAIL_SMTP_PASSWORD) {
      throw new Error("EMAIL_SMTP_USER and EMAIL_SMTP_PASSWORD must be set together");
    }
  }
  if (parsed.OTP_CHANNEL !== null && !IMPLEMENTED_OTP_CHANNELS.has(parsed.OTP_CHANNEL)) {
    throw new Error(`OTP_CHANNEL=${parsed.OTP_CHANNEL} is not implemented yet; use fake or leave it unset`);
  }
  if (parsed.OTP_CHANNEL !== null && parsed.OTP_HMAC_KEY === null) {
    throw new Error(`OTP_HMAC_KEY is required when OTP_CHANNEL is set and DEPLOY_ENV=${parsed.DEPLOY_ENV}`);
  }
  return parsed;
}

/** True in development and test deployments, where dev-only pages and the fake outbox exist. */
export function isDevLike(value: Pick<Env, "DEPLOY_ENV">): boolean {
  return value.DEPLOY_ENV === "development" || value.DEPLOY_ENV === "test";
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
