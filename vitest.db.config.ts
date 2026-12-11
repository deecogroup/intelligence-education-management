import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { dbTestEnv } from "./tests/db/load-env";

// Integration tests against a real PostgreSQL (pnpm test:db). Kept out of `pnpm test` so unit
// tests need no database. Needs DATABASE_URL (app role) and DATABASE_OWNER_URL (owner role),
// from the environment or .env.local.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Next.js resolves "server-only" itself; outside Next (tests) it is a no-op.
      "server-only": fileURLToPath(new URL("./node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    include: ["tests/db/**/*.test.ts"],
    environment: "node",
    env: dbTestEnv(),
    globalSetup: ["tests/db/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
