import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// The request-context guard (eslint.config.mjs, issue #50): only src/db sets app.* settings,
// and only src/jobs reaches @/db/platform. This test fails if the rule is removed or weakened.
const eslint = new ESLint();
const ruleIds = async (code: string, filePath: string) =>
  (await eslint.lintText(code, { filePath }))[0].messages.map((m) => m.ruleId);

describe("request-context lint guard", () => {
  it("forbids set_config, current_setting and app.* settings outside src/db", async () => {
    for (const code of [
      "export const q = `select set_config('app.tenant_id', '', true)`;",
      'export const s = "app.actor_type";',
      'export const s = "app.role";',
      "export const s = `current_setting('x')`;",
      // Postgres setting and function names are case-insensitive.
      "export const q = `SELECT SET_CONFIG('APP.ROLE', 'owner', true)`;",
      'export const q = "SET LOCAL APP.ACTOR_TYPE = \'system\'";',
      "export const q = `select Current_Setting('App.Tenant_Id')`;",
    ]) {
      expect(await ruleIds(code, "src/lib/probe.ts"), code).toContain("no-restricted-syntax");
      expect(await ruleIds(code, "src/lib/probe.mjs"), code).toContain("no-restricted-syntax");
      expect(await ruleIds(code, "scripts/db/probe.mts"), code).toContain("no-restricted-syntax");
      expect(await ruleIds(code, "scripts/probe.mjs"), code).toContain("no-restricted-syntax");
      expect(await ruleIds(code, "scripts/probe.js"), code).toContain("no-restricted-syntax");
      expect(await ruleIds(code, "src/db/probe.ts"), code).not.toContain("no-restricted-syntax");
    }
    expect(await ruleIds('export const s = "app.example.com";', "src/lib/probe.ts")).toEqual([]);
    expect(await ruleIds('export const s = "APP.EXAMPLE.COM";', "scripts/probe.mjs")).toEqual([]);
  });

  it("keeps @/db/platform for the job scheduler", async () => {
    const code = 'import { listActiveTenantIds } from "@/db/platform";\nexport const f = listActiveTenantIds;\n';
    expect(await ruleIds(code, "src/lib/probe.ts")).toContain("no-restricted-imports");
    expect(await ruleIds(code, "src/jobs/probe.ts")).not.toContain("no-restricted-imports");
  });

  it("keeps @/db/support for the admin side of support access", async () => {
    for (const source of ["@/db/support", "@/db/support-pool"]) {
      const code = `import * as s from "${source}";\nexport const f = s;\n`;
      for (const file of ["src/lib/probe.ts", "src/jobs/probe.ts", "src/app/admin/probe.ts", "src/features/support-access/center/probe.ts"]) {
        expect(await ruleIds(code, file), `${source} ${file}`).toContain("no-restricted-imports");
      }
    }
    const code = 'import { adminSignInBegin } from "@/db/support";\nexport const f = adminSignInBegin;\n';
    expect(await ruleIds(code, "src/features/support-access/admin/probe.ts")).not.toContain("no-restricted-imports");
  });
}, 60_000);
