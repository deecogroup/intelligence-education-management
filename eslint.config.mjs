import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

function restrictedImports(blockFakeData, blockPlatform = true, workerPath = false, blockSupport = true) {
  return {
    paths: [
      // Worker guard: the audit index has "server-only" and crashes the worker (tsx, outside Next).
      ...(workerPath ? [{ name: "@/lib/audit", message: 'Import from "@/lib/audit/write": the index is server-only and crashes the worker.' }] : []),
      { name: "postgres", message: "Use withTenant() from @/db." },
      { name: "drizzle-orm/postgres-js", message: "Use withTenant() from @/db." },
    ],
    patterns: [
      {
        group: ["@/db/client", "@/db/tenant", "**/db/client"],
        message: "Import from @/db and run queries inside withTenant().",
      },
      // The support login's functions (ADR 0027 §11): the admin side of support access alone.
      ...(blockSupport
        ? [{ group: ["@/db/support", "@/db/support-pool", "**/db/support", "**/db/support-pool"], message: "Only src/features/support-access/admin/ uses the support login." }]
        : []),
      ...(blockPlatform
        ? [{ group: ["@/db/platform", "**/db/platform"], message: "Platform-level reads are for the job scheduler (src/jobs/) only." }]
        : []),
      ...(blockFakeData
        ? [{ group: ["@/lib/fake", "@/lib/fake/*", "**/lib/fake/*", "./fake/*", "**/fake/*"], message: "Fake data is for tests and scripts only. Use @/lib/phone for phone rules." }]
        : []),
    ],
  };
}

// Request-context guard (ADR 0006 Consequences, issue #50): the transaction settings read by
// row-level security (app.tenant_id, app.actor_type, app.user_id, app.role, app.branch_ids, and
// any future app.*_id/_ids/_type) are set only by src/db (withTenant, withSystemActor,
// listActiveTenantIds). Any string that calls set_config/current_setting or names such a
// setting is an error elsewhere. DB tests (tests/db) may set them to simulate attacks.
// Case-insensitive: Postgres setting and function names are (SET_CONFIG('APP.ROLE', ...),
// SET LOCAL APP.ACTOR_TYPE ...). Covers TS and JS sources in src/ (outside src/db) and scripts/.
const CONTEXT_SETTING = String.raw`set_config|current_setting|\bapp\.(role|[a-z_]+_(id|ids|type))\b`;
const contextSettingRule = [
  "error",
  {
    selector: `Literal[value=/${CONTEXT_SETTING}/i]`,
    message: "Request-context settings (set_config, app.*) are set only in src/db/. Use withTenant() or withSystemActor() from @/db.",
  },
  {
    selector: `TemplateElement[value.raw=/${CONTEXT_SETTING}/i]`,
    message: "Request-context settings (set_config, app.*) are set only in src/db/. Use withTenant() or withSystemActor() from @/db.",
  },
];

// Client-bundle guard (#230 review): a "use client" module must not import the database layer or
// the audit writer (both reach Postgres; write.ts has no "server-only" marker so the worker can
// use it outside Next). Type-only imports are erased and allowed, as are @/db/schema constants.
// ESLint scopes rules by path, not by directive, so this is a syntax rule on the directive.
const SERVER_ONLY_MODULES = String.raw`^(@\/db|@\/db\/(client|tenant|platform)|@\/lib\/audit|@\/lib\/audit\/write|.*\/audit\/write)$`;
const clientImportRule = [
  {
    selector: `Program:has(> ExpressionStatement[directive="use client"]) ImportDeclaration[importKind!="type"][source.value=/${SERVER_ONLY_MODULES}/]`,
    message: 'A "use client" module must not import @/db or the audit writer: they run on the server only.',
  },
  {
    selector: `Program:has(> ExpressionStatement[directive="use client"]) ImportExpression[source.value=/${SERVER_ONLY_MODULES}/]`,
    message: 'A "use client" module must not import @/db or the audit writer: they run on the server only.',
  },
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Tenancy guard: application code reaches the database only through withTenant() from "@/db".
  // Fake-data guard: generated fake data stays in tests and scripts, never in app code.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/db/**", "src/jobs/**"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true)] },
  },
  {
    files: ["src/jobs/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true, false, true)] },
  },
  {
    // Files shared by a job and the app (no "server-only" marker) follow the same worker guard.
    files: ["src/features/*/sync.ts"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true, true, true)] },
  },
  {
    // Usage counts (issue #182): shared by the usage jobs and the platform script, so no audit index.
    files: ["src/features/usage/recalculate.ts"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true, true, true)] },
  },
  {
    // The platform operator's read of usage counts (issue #182): the one file outside src/jobs/ that may
    // import @/db/platform, as the script scripts/usage.mts is its only caller. Kept to this one file.
    files: ["src/features/usage/platform.ts"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true, false, true)] },
  },
  {
    files: ["src/**/*.{ts,tsx,mts,js,mjs}", "scripts/**/*.{ts,tsx,mts,js,mjs}"],
    ignores: ["src/db/**"],
    rules: { "no-restricted-syntax": [...contextSettingRule, ...clientImportRule] },
  },
  {
    files: ["src/**/*.test.{ts,tsx}", "src/**/test-support/**", "src/lib/fake/**"],
    ignores: ["src/db/**"],
    rules: { "no-restricted-imports": ["error", restrictedImports(false)] },
  },
  {
    files: ["src/features/support-access/admin/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", restrictedImports(true, true, false, false)] },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated by scripts/design/build-demo.mts (ADR 0015); never committed.
    "demo-site/**",
    ".demo-work/**",
  ]),
]);

export default eslintConfig;
