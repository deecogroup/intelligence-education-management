import { beforeEach, describe, expect, it, vi } from "vitest";

// #575, ADR 0021: the payroll and commission downloads check the role before they count the request,
// so a wrong role gets 403 (audited) however often it asks, never 429, and uses up no budget.

const OWN_BRANCH = "00000000-0000-4000-8000-0000000000b1";
const OTHER_BRANCH = "00000000-0000-4000-8000-0000000000b2";
const ID = "00000000-0000-4000-8000-0000000000aa";

const state = vi.hoisted(() => ({ role: "owner", denied: 0, counted: [] as string[], transactions: 0 }));

// The user is already over the limit: whoever passes the role check gets 429.
vi.mock("@/lib/auth/user-request-limit", async () => {
  const { errorResponse } = await import("@/lib/errors");
  return {
    limitUserRequest: async (_request: Request, _ctx: unknown, requestClass: string) => {
      state.counted.push(requestClass);
      return errorResponse("rate_limited");
    },
  };
});
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireStaffRoute: async () => {
    const ctx = { tenantId: "t", userId: "u", role: state.role, branchIds: [OWN_BRANCH], actorType: "user" };
    return { ...ctx, ctx };
  },
}));
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  withTenant: async () => {
    state.transactions += 1;
    throw new Error("no transaction expected");
  },
}));
vi.mock("@/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit")>()),
  auditPermissionDenied: async () => {
    state.denied += 1;
  },
}));

const request = (query = "") => new Request(`https://mau-a.example.test/api/x${query}`, { headers: { host: "mau-a.example.test" } });
const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) }) as never;
const month = async (branchId: string) =>
  (await import("./commission/statements/export/route")).GET(request(`?month=2026-11&branchId=${branchId}`));

const downloads = {
  payrollPeriod: async () => (await import("./payroll/periods/[periodId]/export/route")).GET(request(), params({ periodId: ID })),
  payStatement: async () =>
    (await import("./payroll/periods/[periodId]/teachers/[teacherId]/pdf/route")).GET(request(), params({ periodId: ID, teacherId: ID })),
  commissionStatement: async () =>
    (await import("./commission/statements/[statementId]/export/route")).GET(request("?format=pdf"), params({ statementId: ID })),
  commissionMonth: () => month(OWN_BRANCH),
  commissionMonthUpperCaseId: () => month(OWN_BRANCH.toUpperCase()),
  commissionMonthOtherBranch: () => month(OTHER_BRANCH),
};
type Download = keyof typeof downloads;

beforeEach(() => {
  Object.assign(state, { role: "owner", denied: 0, counted: [], transactions: 0 });
});

describe("pay downloads of a user over the limit", () => {
  it.each<[Download, string]>([
    ["payrollPeriod", "teacher"],
    ["payrollPeriod", "sales"],
    ["payStatement", "teacher"],
    ["payStatement", "sales"],
    ["commissionStatement", "hr"],
    ["commissionStatement", "teacher"],
    ["commissionMonth", "hr"],
    ["commissionMonth", "teacher"],
    ["commissionMonth", "sales"],
    ["commissionMonthOtherBranch", "branch_manager"],
    ["commissionMonthOtherBranch", "accountant"],
  ])("%s as %s: 403 every time, each one audited, none counted", async (download, role) => {
    state.role = role;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const res = await downloads[download]();
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(state.denied).toBe(attempt);
    }
    expect(state.counted).toEqual([]);
    expect(state.transactions).toBe(0);
  });

  it.each<[Download, string]>([
    ["payrollPeriod", "hr"],
    ["payStatement", "accountant"],
    ["commissionStatement", "sales"],
    ["commissionMonth", "branch_manager"],
    ["commissionMonthUpperCaseId", "accountant"],
  ])("%s as %s: the role is allowed, so the limit answers 429 before any work", async (download, role) => {
    state.role = role;
    const res = await downloads[download]();
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: "rate_limited" } });
    expect(state.counted).toEqual(["report_download"]);
    expect(state.denied).toBe(0);
    expect(state.transactions).toBe(0);
  });
});
