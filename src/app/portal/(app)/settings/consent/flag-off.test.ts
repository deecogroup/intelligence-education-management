// Consent withdrawal (#175) behind FEATURE_CONSENT_WITHDRAWAL (ADR 0010 §5): with the flag off the
// settings page is not found, the action answers not_found before any tenant transaction or
// service call, and the "Thêm" menu has no entry; with it on the action refuses a guardian whose
// first consent screen (#45) is still pending and otherwise reaches the service. The flag is read
// through the real consentWithdrawalEnabled() from the parsed environment (mocked here).
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  flag: "off" as "on" | "off",
  pending: false,
  calls: [] as string[],
  tx: 0,
}));

const session = { tenantId: "t1", portalAccountId: "p1", kind: "guardian" as const };

vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_CONSENT_WITHDRAWAL: m.flag }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/auth/portal", () => ({ requirePortal: async () => session }));
vi.mock("@/lib/auth/portal/actions", () => ({ portalSignOut: async () => undefined }));
vi.mock("@/lib/auth/portal/cookie", () => ({ readPortalCookie: async () => null, clearPortalCookie: async () => undefined }));
vi.mock("@/lib/auth/portal/service", () => ({ deletePortalSession: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined, auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/features/portal-consent/guard", () => ({
  portalConsentPending: async () => m.pending,
  requirePortalConsent: async () => undefined,
}));
vi.mock("@/features/portal-timetable/flag", () => ({ portalTimetableEnabled: () => true }));
vi.mock("@/db", () => ({
  anonymousContext: (tenantId: string) => ({ tenantId }),
  withTenant: (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    m.tx += 1;
    return fn({});
  },
}));
vi.mock("@/features/consent-withdrawal/service", () => ({
  getConsentSettings: async () => {
    m.calls.push("getConsentSettings");
    return [];
  },
  changeConsent: async () => {
    m.calls.push("changeConsent");
    return { ok: true, data: { changed: true, remaining: 1 } };
  },
}));
vi.mock("@/features/teachers/timetable", () => ({ tenantTimeZone: async () => "Asia/Ho_Chi_Minh" }));

import PortalMorePage from "../../more/page";
import { changeConsentAction } from "./actions";
import PortalConsentSettingsPage from "./page";

const input = { studentId: "a1000000-0000-4000-8000-000000000001", scope: "messages", decision: "withdrawn" };

/** Renders the async server component wrapped in the page's <Suspense> one level deep. */
async function renderInner(page: ReactElement<{ children: ReactElement }>): Promise<ReactNode> {
  const inner = page.props.children as ReactElement<Record<string, unknown>> & { type: (p: unknown) => Promise<ReactNode> };
  return inner.type(inner.props);
}

/** Every data-testid in a rendered element tree. */
function testIds(node: ReactNode): string[] {
  if (node === null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(testIds);
  const props = (node as ReactElement<Record<string, unknown>>).props ?? {};
  const own = typeof props["data-testid"] === "string" ? [props["data-testid"] as string] : [];
  return [...own, ...testIds(props.children as ReactNode)];
}

beforeEach(() => {
  m.calls = [];
  m.tx = 0;
  m.pending = false;
});

describe("FEATURE_CONSENT_WITHDRAWAL off", () => {
  beforeEach(() => {
    m.flag = "off";
  });

  it("the action answers not_found without opening a transaction or calling the service", async () => {
    expect(await changeConsentAction(input)).toEqual({ ok: false, error: { code: "not_found" } });
    expect(m.calls).toEqual([]);
    expect(m.tx).toBe(0);
  });

  it("the settings page is not found and reads nothing", async () => {
    await expect(renderInner(PortalConsentSettingsPage() as never)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(m.calls).toEqual([]);
  });

  it("the Thêm menu has no consent entry", async () => {
    const tree = await renderInner(PortalMorePage({ searchParams: Promise.resolve({}) } as never) as never);
    const ids = testIds(tree);
    expect(ids).toContain("more-absence");
    expect(ids).not.toContain("more-consent");
  });
});

describe("FEATURE_CONSENT_WITHDRAWAL on", () => {
  beforeEach(() => {
    m.flag = "on";
  });

  it("the Thêm menu has the consent entry", async () => {
    const tree = await renderInner(PortalMorePage({ searchParams: Promise.resolve({}) } as never) as never);
    expect(testIds(tree)).toContain("more-consent");
  });

  it("the action refuses a guardian whose first consent screen (#45) is pending, before any transaction", async () => {
    m.pending = true;
    expect(await changeConsentAction(input)).toEqual({ ok: false, error: { code: "portal.consent_pending" } });
    expect(m.calls).toEqual([]);
    expect(m.tx).toBe(0);
  });

  it("the action reaches the service", async () => {
    expect(await changeConsentAction(input)).toEqual({ ok: true, data: { changed: true } });
    expect(m.calls).toEqual(["changeConsent"]);
  });
});
