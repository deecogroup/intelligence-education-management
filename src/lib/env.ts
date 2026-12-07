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
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production" && !value.APP_ROOT_DOMAIN) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_ROOT_DOMAIN"],
        message: "APP_ROOT_DOMAIN is required when NODE_ENV=production",
      });
    }
  })
  .transform((value) => ({ ...value, APP_ROOT_DOMAIN: value.APP_ROOT_DOMAIN ?? DEV_ROOT_DOMAIN }));

export type Env = z.infer<typeof schema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  return schema.parse(source);
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
