import { beforeEach, describe, expect, it, vi } from "vitest";

// #120 / #267: how the commit route answers when the database refuses an enrolment insert
// (rolled back): the overdue guard (23514 enrolment_overdue_block) and a malformed
// payments.overdue_blocks_enrolment setting (22023) each get their own code, not a 500.

const thrown = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@/features/import/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/import/runtime")>()),
  importWizardEnabled: () => true,
  importDeps: () => ({}),
}));
vi.mock("@/features/import/route-support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/import/route-support")>()),
  importJobRoute: async () => {
    throw thrown.error;
  },
}));
const markFailed = vi.hoisted(() => vi.fn());
vi.mock("@/features/import/commit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/import/commit")>()),
  markImportFailed: markFailed,
}));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireStaffRoute: async () => ({
    ctx: { tenantId: "t", userId: "u", role: "owner", branchIds: [], actorType: "user" },
  }),
}));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (k: string) => k }));

const JOB = "00000000-0000-4000-8000-0000000000aa";
const post = async () => {
  const { POST } = await import("./route");
  return POST(new Request("https://mau-a.example/api/import/jobs/x/commit", { method: "POST" }), { params: Promise.resolve({ jobId: JOB }) } as never);
};
const pgError = (code: string, extra: Record<string, unknown>) => Object.assign(new Error("failed query"), { cause: Object.assign(new Error(String(extra.message ?? "pg")), { code, ...extra }) });

beforeEach(() => {
  thrown.error = null;
  markFailed.mockClear();
});

describe("commit route: database refusals of an enrolment import", () => {
  it("maps 23514 enrolment_overdue_block to 409 import.overdue_blocked", async () => {
    thrown.error = pgError("23514", { constraint_name: "enrolment_overdue_block" });
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "import.overdue_blocked" } });
  });

  it("maps 22023 from the malformed overdue setting to 409 import.overdue_setting_invalid", async () => {
    thrown.error = pgError("22023", { message: "tenant setting payments.overdue_blocks_enrolment must be true or false" });
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "import.overdue_setting_invalid" } });
  });

  it("maps a merged student or parent refusal to 409 import.check_changed and does not mark the job failed", async () => {
    thrown.error = pgError("23514", { constraint_name: "guardian_merged_target" });
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "import.check_changed" } });
    expect(markFailed).not.toHaveBeenCalled();
  });
});
