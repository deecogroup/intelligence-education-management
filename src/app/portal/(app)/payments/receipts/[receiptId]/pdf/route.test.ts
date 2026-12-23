import { beforeEach, describe, expect, it, vi } from "vitest";

// #591 (ADR 0021): the portal receipt PDF is limited per family sign-in. The counting itself is tested
// in tests/db/user-request-limit.test.ts, the receipt rules in tests/db/portal-payments.test.ts.

const SESSION = { tenantId: "t", portalAccountId: "p", kind: "guardian", studentIds: ["s"] };
const state = vi.hoisted(() => ({ limited: false, view: null as unknown, steps: [] as string[], counted: [] as unknown[] }));

vi.mock("@/lib/auth/user-request-limit", async () => {
  const { errorResponse } = await import("@/lib/errors");
  return {
    limitPortalReceiptDownload: async (_request: Request, session: unknown) => {
      state.steps.push("count");
      state.counted.push(session);
      return state.limited ? errorResponse("rate_limited") : null;
    },
  };
});
vi.mock("@/lib/auth/portal", () => ({
  requirePortal: async () => {
    state.steps.push("sign-in");
    return SESSION;
  },
}));
vi.mock("@/features/portal-consent/guard", () => ({
  requirePortalConsent: async () => void state.steps.push("consent"),
}));
vi.mock("@/features/portal-timetable/flag", () => ({ portalTimetableEnabled: () => true }));
vi.mock("@/features/portal-payments/service", () => ({
  getPortalReceipt: async () => {
    state.steps.push("read");
    return state.view;
  },
  recordPortalReceiptDownload: async () => void state.steps.push("audit"),
}));
vi.mock("@/features/receipts/labels", () => ({ makeReceiptLabels: () => ({}) }));
vi.mock("@/features/receipts/pdf", () => ({ renderReceiptPdf: async () => new Uint8Array([37, 80, 68, 70]) }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (k: string) => k }));
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  withTenant: async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}));

const get = async () => {
  const { GET } = await import("./route");
  return GET(new Request("https://mau-a.example.test/portal/payments/receipts/x/pdf"), {
    params: Promise.resolve({ receiptId: "00000000-0000-4000-8000-0000000000aa" }),
  } as never);
};

beforeEach(() => {
  state.limited = false;
  state.view = { receiptNumber: "MAU-26-000001" };
  state.steps = [];
  state.counted = [];
});

describe("GET /portal/payments/receipts/[receiptId]/pdf", () => {
  it("counts the family's request after sign-in and consent, before the receipt is read", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(state.steps).toEqual(["sign-in", "consent", "count", "read", "audit"]);
    expect(state.counted).toEqual([SESSION]);
  });

  it("past the limit: 429 rate_limited, uncached, nothing read, audited as a download or rendered", async () => {
    state.limited = true;
    const res = await get();
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: "rate_limited" } });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(state.steps).toEqual(["sign-in", "consent", "count"]);
  });

  it("a receipt the account may not see is still 404, and counted", async () => {
    state.view = null;
    const res = await get();
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(state.counted).toHaveLength(1);
  });
});
