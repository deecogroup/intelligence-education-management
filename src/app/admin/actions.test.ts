// A Server Action can be posted to any page of any host by its id (ADR 0027 §4), and the proxy's path rules do not
// stop that. So each admin action must refuse a center host and the root domain itself, before it reads or writes
// anything; and the staff sign-in must refuse the support host.
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ origin: "http://mau-a.localhost:3000" }));
const site = vi.hoisted(() => ({ kind: "tenant" as "tenant" | "apex" | "admin" | "not-found" }));
const calls = vi.hoisted(() => ({ visits: vi.fn(), signIn: vi.fn(), setup: vi.fn(), signOut: vi.fn(), session: vi.fn(), setCookie: vi.fn(), staffSignIn: vi.fn(), center: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/features/support-access/center/flag", () => ({ supportAccessEnabled: () => true }));
vi.mock("@/db", async (original) => ({ ...(await original<typeof import("@/db")>()), withTenant: calls.center }));

vi.mock("@/lib/tenancy/current", () => ({ getCurrentSite: async () => ({ kind: site.kind }) }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "admin.localhost:3000", origin: request.origin }),
  cookies: async () => ({ get: () => ({ value: "A".repeat(43) }), set: calls.setCookie }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/features/support-access/admin/sign-in", () => ({ signInAdmin: calls.signIn }));
vi.mock("@/features/support-access/admin/setup", () => ({ completeSetup: calls.setup }));
vi.mock("@/features/support-access/admin/session", () => ({ adminSession: calls.session, endAdminSession: calls.signOut }));
vi.mock("@/features/support-access/admin/visits", () => ({
  findCenter: calls.visits,
  createRequest: calls.visits,
  withdrawRequest: calls.visits,
  openVisit: calls.visits,
  endVisit: calls.visits,
  isSupportId: () => true,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/sign-in", () => ({ signInWithPassword: calls.staffSignIn }));

import {
  adminSignOut,
  endSupportVisit,
  findSupportCenter,
  openSupportVisit,
  requestSupportAccess,
  withdrawSupportRequest,
} from "./actions";
import { completeAdminSetup } from "./setup/[token]/actions";
import { adminSignIn } from "./sign-in/actions";
import { signIn } from "@/lib/auth/actions";
import { cancelSupportApprovalAction, decideSupportAccessAction, endSupportAccessAction } from "@/features/support-access/center/actions";

const form = () => {
  const f = new FormData();
  f.set("email", "ho-tro@example.com");
  f.set("password", "test-only-support-password");
  f.set("code", "000000");
  f.set("token", "A".repeat(43));
  return f;
};

const signedInActions: ((f: FormData) => Promise<unknown>)[] = [
  (f) => findSupportCenter(undefined, f),
  (f) => requestSupportAccess(undefined, f),
  withdrawSupportRequest,
  (f) => openSupportVisit(undefined, f),
  endSupportVisit,
];

describe("admin actions posted to another host", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["tenant", "apex", "not-found"] as const)("are not found on a %s host and touch nothing", async (kind) => {
    site.kind = kind;
    await expect(adminSignIn(undefined, form())).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(completeAdminSetup({ expired: true }, form())).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(adminSignOut()).rejects.toThrow("NEXT_NOT_FOUND");
    for (const action of signedInActions) await expect(action(form())).rejects.toThrow("NEXT_NOT_FOUND");
    for (const [name, call] of Object.entries(calls)) expect(call, name).not.toHaveBeenCalled();
  });

  it("answers a payload that is not a form like any refusal", async () => {
    site.kind = "admin";
    request.origin = "http://admin.localhost:3000";
    const payload = { email: "ho-tro@example.com" } as unknown as FormData;
    expect(await adminSignIn(undefined, payload)).toEqual({ error: "refused", email: "" });
    expect(await completeAdminSetup({ expired: true }, payload)).toEqual({ expired: true });
    expect(calls.signIn).not.toHaveBeenCalled();
    expect(calls.setup).not.toHaveBeenCalled();
  });

  it("refuses a sibling subdomain's Origin on the admin host without checking anything", async () => {
    site.kind = "admin";
    request.origin = "http://mau-b.localhost:3000";
    expect(await adminSignIn(undefined, form())).toEqual({ error: "refused", email: "ho-tro@example.com" });
    expect(await completeAdminSetup({ expired: true }, form())).toEqual({ expired: true });
    expect(calls.signIn).not.toHaveBeenCalled();
    expect(calls.setup).not.toHaveBeenCalled();
    calls.session.mockResolvedValue({ sessionHash: "a".repeat(64) });
    await adminSignOut();
    expect(calls.signOut).not.toHaveBeenCalled();
    for (const action of signedInActions) await action(form());
    expect(calls.visits).not.toHaveBeenCalled();
  });
});

describe("center owner actions posted to the support host", () => {
  it("find no staff session there, whatever cookie comes along", async () => {
    vi.clearAllMocks();
    site.kind = "admin";
    for (const action of [decideSupportAccessAction, cancelSupportApprovalAction, endSupportAccessAction]) {
      await expect(action({ id: "00000000-0000-4000-8000-000000000001", decision: "approved" })).rejects.toThrow("NEXT_REDIRECT /login");
    }
    expect(calls.center).not.toHaveBeenCalled();
  });
});

describe("the staff sign-in posted to the support host", () => {
  it("signs nobody in", async () => {
    vi.clearAllMocks();
    site.kind = "admin";
    expect(await signIn(undefined, form())).toEqual({ error: "invalid" });
    expect(calls.staffSignIn).not.toHaveBeenCalled();
    expect(calls.setCookie).not.toHaveBeenCalled();
  });
});
