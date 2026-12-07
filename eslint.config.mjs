import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

function restrictedImports(blockFakeData) {
  return {
    paths: [
      { name: "postgres", message: "Use withTenant() from @/db." },
      { name: "drizzle-orm/postgres-js", message: "Use withTenant() from @/db." },
    ],
    patterns: [
      {
        group: ["@/db/client", "@/db/tenant", "**/db/client"],
        message: "Import from @/db and run queries inside withTenant().",
      },
      ...(blockFakeData
        ? [{ group: ["@/lib/fake", "@/lib/fake/*", "**/lib/fake/*", "./fake/*", "**/fake/*"], message: "Fake data is for tests and scripts only. Use @/lib/phone for phone rules." }]
        : []),
    ],
  };
}

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Tenancy guard: application code reaches the database only through withTenant() from "@/db".
  // Fake-data guard: generated fake data stays in tests and scripts, never in app code.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/db/**"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true)] },
  },
  {
    files: ["src/**/*.test.{ts,tsx}", "src/**/test-support/**", "src/lib/fake/**"],
    ignores: ["src/db/**"],
    rules: { "no-restricted-imports": ["error", restrictedImports(false)] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
