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

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    // App role (iem_app): row-level security applies. Used by the web app and tests.
    DATABASE_URL: z.string().url().optional(),
    // Migration owner role (iem_owner): used only by db:migrate, db:rollback and db:seed.
    DATABASE_OWNER_URL: z.string().url().optional(),
    // Root domain that center subdomains hang off, e.g. `yourapp.com`. Required in production.
    APP_ROOT_DOMAIN: z.string().trim().min(1).optional(),
    // Import wizard (#11). "demo" runs it with a fake tenant and in-memory storage, for
    // local work and end-to-end tests only, until sign-in (#5) and roles (#6) exist.
    // Never set it on staging or production; parseEnv refuses it unless the root domain
    // is localhost. Sign-in (#5) and roles (#6) remove the demo context.
    FEATURE_IMPORT_WIZARD: z.enum(["off", "demo"]).default("off"),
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
    };
  });

export type Env = z.infer<typeof schema>;

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.parse(source);
  // The demo import context has no sign-in: refuse it anywhere but a local machine.
  if (parsed.FEATURE_IMPORT_WIZARD === "demo" && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error("FEATURE_IMPORT_WIZARD=demo is only allowed when APP_ROOT_DOMAIN is localhost");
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
  if (parsed.OTP_CHANNEL !== null && !IMPLEMENTED_OTP_CHANNELS.has(parsed.OTP_CHANNEL)) {
    throw new Error(`OTP_CHANNEL=${parsed.OTP_CHANNEL} is not implemented yet; use fake or leave it unset`);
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
