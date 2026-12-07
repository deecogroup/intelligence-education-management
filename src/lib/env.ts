import { z } from "zod";

// All configuration comes from environment variables (portability rule).
// Add each new variable here and in .env.example.
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url().optional(),
  APP_ROOT_DOMAIN: z.string().min(1).default("localhost:3000"),
  // Import wizard (#11). "demo" runs it with a fake tenant and in-memory storage, for
  // local work and end-to-end tests only, until sign-in (#5) and roles (#6) exist.
  // Never set it on staging or production.
  FEATURE_IMPORT_WIZARD: z.enum(["off", "demo"]).default("off"),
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
