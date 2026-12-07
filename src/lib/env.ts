import { z } from "zod";

// All configuration comes from environment variables (portability rule).
// Add each new variable here and in .env.example.
//
// Validated lazily on first use (request time or server start), never at import time, so
// `next build` does not need runtime-only variables.

/** Local development default. Never used in production: there it must be set explicitly. */
export const DEV_ROOT_DOMAIN = "localhost:3000";

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    // App role (iem_app): row-level security applies. Used by the web app and tests.
    DATABASE_URL: z.string().url().optional(),
    // Migration owner role (iem_owner): used only by db:migrate, db:rollback and db:seed.
    DATABASE_OWNER_URL: z.string().url().optional(),
    // Root domain that center subdomains hang off, e.g. `yourapp.com`. Required in production.
    APP_ROOT_DOMAIN: z.string().trim().min(1).optional(),
    // Import wizard (#11). "demo" runs it on a seeded fake center (from the subdomain) as a
    // seeded staff user chosen per request, for local work and end-to-end tests only, until
    // sign-in (#5) and roles (#6) exist. Never set it on staging or production; parseEnv
    // refuses it unless the root domain is localhost.
    FEATURE_IMPORT_WIZARD: z.enum(["off", "demo"]).default("off"),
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
  .transform((value) => ({
    ...value,
    APP_ROOT_DOMAIN: value.APP_ROOT_DOMAIN ?? DEV_ROOT_DOMAIN,
    TRUSTED_PROXY_HOPS: value.TRUSTED_PROXY_HOPS ?? 0,
  }));

export type Env = z.infer<typeof schema>;

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.parse(source);
  // The demo import context has no sign-in: refuse it anywhere but a local machine.
  if (parsed.FEATURE_IMPORT_WIZARD === "demo" && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error("FEATURE_IMPORT_WIZARD=demo is only allowed when APP_ROOT_DOMAIN is localhost");
  }
  return parsed;
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
