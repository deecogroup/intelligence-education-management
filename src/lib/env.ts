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
});

export type Env = z.infer<typeof schema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  return schema.parse(source);
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
