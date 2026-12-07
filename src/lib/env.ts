import { z } from "zod";

// All configuration comes from environment variables (portability rule).
// Add each new variable here and in .env.example.
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // App role (iem_app): row-level security applies. Used by the web app and tests.
  DATABASE_URL: z.string().url().optional(),
  // Migration owner role (iem_owner): used only by db:migrate, db:rollback and db:seed.
  DATABASE_OWNER_URL: z.string().url().optional(),
  APP_ROOT_DOMAIN: z.string().min(1).default("localhost:3000"),
  // Import wizard (#11). "demo" runs it with a fake tenant and in-memory storage, for
  // local work and end-to-end tests only, until sign-in (#5) and roles (#6) exist.
  // Never set it on staging or production; parseEnv refuses it unless the root domain
  // is localhost. Sign-in (#5) and roles (#6) remove the demo context.
  FEATURE_IMPORT_WIZARD: z.enum(["off", "demo"]).default("off"),
});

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
