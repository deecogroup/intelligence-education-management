import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Tenancy guard: application code reaches the database only through withTenant() from "@/db".
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/db/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "postgres", message: "Use withTenant() from @/db." },
            { name: "drizzle-orm/postgres-js", message: "Use withTenant() from @/db." },
          ],
          patterns: [
            {
              group: ["@/db/client", "@/db/tenant", "**/db/client"],
              message: "Import from @/db and run queries inside withTenant().",
            },
          ],
        },
      ],
    },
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
