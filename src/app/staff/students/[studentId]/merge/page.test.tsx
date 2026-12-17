// The merge page (#171) behind FEATURE_RECORD_MERGE: off, it is not found for everyone (the owner too), before
// any translation, permission check or record lookup; the flag is read through the real recordMergeEnabled().
import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ flag: "off" as "on" | "off", looked: [] as string[] }));

class NotFound extends Error {}
vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_RECORD_MERGE: m.flag }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => {
    m.looked.push("translations");
    return (k: string) => k;
  },
}));
vi.mock("@/lib/auth", () => ({ requireStaff: async () => ({ ctx: { tenantId: "t1" }, tenantId: "t1", userId: "u1", role: "owner", branchIds: ["b1"] }) }));
vi.mock("@/lib/permissions", () => ({
  checkPageAccess: async () => {
    m.looked.push("access");
    return true;
  },
  auditForbidden: async () => undefined,
  isForbiddenError: () => false,
}));
vi.mock("@/db", () => ({
  withTenant: () => {
    m.looked.push("db");
    throw new Error("no database in this test");
  },
}));
vi.mock("@/features/record-merge/service", () => ({}));
vi.mock("./merge-compare", () => ({ MergeCompare: () => null }));

import MergePage from "./page";

const STUDENT = "a1000000-0000-4000-8000-000000000001";

/** The page wraps its async content in Suspense; render that content directly. */
async function content(searchParams: Record<string, string> = {}) {
  const page = MergePage({ params: Promise.resolve({ studentId: STUDENT }), searchParams: Promise.resolve(searchParams) } as never) as ReactElement<{ children: ReactElement }>;
  const inner = page.props.children;
  expect(isValidElement(inner)).toBe(true);
  const render = inner.type as (props: unknown) => Promise<unknown>;
  return render(inner.props);
}

beforeEach(() => {
  m.looked = [];
});

describe("merge page and FEATURE_RECORD_MERGE", () => {
  it("off: not found, for the student merge and the parent merge, before anything is read", async () => {
    m.flag = "off";
    await expect(content()).rejects.toBeInstanceOf(NotFound);
    await expect(content({ parent: "a2000000-0000-4000-8000-000000000002" })).rejects.toBeInstanceOf(NotFound);
    expect(m.looked).toEqual([]);
  });

  it("on: the page goes on to the permission check", async () => {
    m.flag = "on";
    await content().catch(() => undefined);
    expect(m.looked).toContain("access");
  });
});
