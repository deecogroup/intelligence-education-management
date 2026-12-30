import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import vi_messages from "../messages/vi.json";
import { config, proxy } from "./proxy";
import { NOT_FOUND_PATH } from "./lib/tenancy/routes";
import { resolveSite, type Site } from "./lib/tenancy/site";

// Next.js's own matcher compiler (internal, untyped): the test exercises the exact regular
// expression Next.js builds from config.matcher. If a Next.js upgrade moves it, update the path.
const { getMiddlewareMatchers } = createRequire(import.meta.url)(
  "next/dist/build/analysis/get-page-static-info",
) as { getMiddlewareMatchers: (matcher: string[], nextConfig: object) => { regexp: string }[] };

vi.mock("./lib/tenancy/site", () => ({ resolveSite: vi.fn() }));

// DEPLOY_ENV for the dev-only path checks (ADR 0009 §4); the rest of the env is real.
const deployEnv = vi.hoisted(() => ({ value: "development" as string }));
const zaloLinking = vi.hoisted(() => ({ value: "off" as "on" | "off" }));
vi.mock("./lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/env")>();
  return { ...actual, env: () => ({ ...actual.env(), DEPLOY_ENV: deployEnv.value, FEATURE_ZALO_LINKING: zaloLinking.value }) };
});

const mockSite = (site: Site) => vi.mocked(resolveSite).mockResolvedValue(site);

const tenant = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  name: "Trung tâm Mẫu B",
  logoUrl: null,
  primaryColor: "#047857",
  isActive: false,
} as unknown as Extract<Site, { kind: "tenant" }>["tenant"];

function request(host: string, path = "/", cookie?: string) {
  return new NextRequest(`http://${host}${path}`, { headers: cookie ? { host, cookie } : { host } });
}

describe("proxy()", () => {
  beforeEach(() => vi.mocked(resolveSite).mockReset());

  it("resolves the raw Host header", async () => {
    mockSite({ kind: "apex" });
    await proxy(request("mau-a.localhost:3000"));
    expect(resolveSite).toHaveBeenCalledWith("mau-a.localhost:3000");
  });

  it("lets an active center's request through", async () => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
    const res = await proxy(request("mau-a.localhost:3000", "/any/path"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("rewrites an unknown host to the not-found path", async () => {
    mockSite({ kind: "not-found" });
    const res = await proxy(request("khong-ton-tai.localhost:3000", "/hoc-vien"));
    expect(new URL(res.headers.get("x-middleware-rewrite")!).pathname).toBe(NOT_FOUND_PATH);
  });

  it("answers a suspended center with the branded 503 page, never cached", async () => {
    mockSite({ kind: "suspended", tenant });
    const res = await proxy(request("mau-b.localhost:3000", "/dang-nhap"));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("x-middleware-next")).toBeNull();
    const html = await res.text();
    expect(html).toContain("<h1>Trung tâm Mẫu B</h1>");
    expect(html).toContain(vi_messages.unavailable.title);
    expect(html).not.toMatch(/<form|<script/i);
  });

  it("serves only the allowed paths on the root domain", async () => {
    mockSite({ kind: "apex" });
    const home = await proxy(request("localhost:3000", "/"));
    expect(home.headers.get("x-middleware-next")).toBe("1");

    const designSystem = await proxy(request("localhost:3000", "/design-system"));
    expect(designSystem.headers.get("x-middleware-next")).toBe("1");

    const sampleLogo = await proxy(request("localhost:3000", "/sample/logo.svg"));
    expect(sampleLogo.headers.get("x-middleware-next")).toBe("1");

    for (const path of ["/sample", "/samplex/logo.svg", "/dang-nhap", "/login", "/staff", "/teacher", "/portal", `/l/${"a".repeat(43)}`]) {
      const other = await proxy(request("localhost:3000", path));
      expect(new URL(other.headers.get("x-middleware-rewrite")!).pathname, path).toBe(NOT_FOUND_PATH);
    }
  });

  it("does not serve root-domain-only pages on a center", async () => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
    const res = await proxy(request("mau-a.localhost:3000", "/design-system"));
    expect(new URL(res.headers.get("x-middleware-rewrite")!).pathname).toBe(NOT_FOUND_PATH);
    expect(res.headers.get("x-middleware-next")).toBeNull();
  });
});

describe("proxy(): the page of a Zalo link code (#137)", () => {
  it("is public on a center with the switch on, and not found with it off", async () => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
    zaloLinking.value = "on";
    expect((await proxy(request("mau-a.localhost:3000", "/zalo"))).headers.get("x-middleware-next")).toBe("1");
    zaloLinking.value = "off";
    const off = await proxy(request("mau-a.localhost:3000", "/zalo"));
    expect(new URL(off.headers.get("x-middleware-rewrite")!).pathname).toBe(NOT_FOUND_PATH);
  });
});

describe("proxy(): signed portal links (#79)", () => {
  const LINK = "Ab_-".repeat(10) + "xyz";
  beforeEach(() => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
  });

  it("lets a link with a token of the right shape through without any cookie", async () => {
    const res = await proxy(request("mau-a.localhost:3000", `/l/${LINK}`));
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/l/short", `/l/${"a".repeat(44)}`, `/l/${"a".repeat(42)}!`, "/l/"])("answers 404 for %s before anything renders", async (path) => {
    const res = await proxy(request("mau-a.localhost:3000", path));
    expect(new URL(res.headers.get("x-middleware-rewrite")!).pathname).toBe(NOT_FOUND_PATH);
  });
});

describe("proxy(): password reset links (#179)", () => {
  beforeEach(() => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
  });

  it("lets a reset link through without any cookie and sends Referrer-Policy: no-referrer", async () => {
    const res = await proxy(request("mau-a.localhost:3000", `/login/reset/${"a".repeat(43)}`));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  });

  it("does not send it on the sign-in page", async () => {
    const res = await proxy(request("mau-a.localhost:3000", "/login/forgot"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("Referrer-Policy")).toBeNull();
  });
});

describe("proxy(): signed portal links (#79)", () => {
  beforeEach(() => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
  });

  it("lets a link through without any cookie and sends Referrer-Policy: no-referrer", async () => {
    const res = await proxy(request("mau-a.localhost:3000", `/l/${"a".repeat(43)}`));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  });
});

describe("proxy(): staff invitation links (#77)", () => {
  beforeEach(() => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
  });

  it("lets an invitation link through without any cookie and sends Referrer-Policy: no-referrer", async () => {
    const res = await proxy(request("mau-a.localhost:3000", `/login/invite/${"a".repeat(43)}`));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  });

  it("does not send it on the sign-in page", async () => {
    const res = await proxy(request("mau-a.localhost:3000", "/login"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("Referrer-Policy")).toBeNull();
  });
});

describe("proxy(): session cookie presence (0004 §6)", () => {
  const TOKEN = "a".repeat(43);
  beforeEach(() => {
    vi.mocked(resolveSite).mockReset();
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
  });

  it.each(["/staff", "/staff/students", "/teacher", "/teacher/timetable"])(
    "redirects %s to /login without a session cookie",
    async (path) => {
      const res = await proxy(request("mau-a.localhost:3000", path));
      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
      expect(new URL(res.headers.get("location")!).host).toBe("mau-a.localhost:3000");
    },
  );

  it("lets a protected path through when the session cookie is present (validated later)", async () => {
    const res = await proxy(request("mau-a.localhost:3000", "/staff", `__Host-iem_session=${TOKEN}`));
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("does not accept the development cookie name unless it is enabled", async () => {
    const res = await proxy(request("mau-a.localhost:3000", "/staff", `iem_session=${TOKEN}`));
    expect(res.status).toBe(307);
  });

  it.each(["/portal", "/portal/learning"])("redirects %s to the portal sign-in without any session cookie", async (path) => {
    const res = await proxy(request("mau-a.localhost:3000", path));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/portal/sign-in");
  });

  it.each(["/portal", "/portal/learning", "/portal/consent"])("answers 403 on %s for someone signed in as staff only (#44 AC8)", async (path) => {
    const res = await proxy(request("mau-a.localhost:3000", path, `__Host-iem_session=${TOKEN}`));
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain(vi_messages.staffOnPortalForbidden.title);
    expect(html).toContain('href="/portal/sign-in"');
    expect(html).toContain('href="/staff"');
    expect(html).not.toMatch(/<form|<script/i);
  });

  it("lets the portal sign-in page and a staff member who is also signed in to the portal through", async () => {
    const signIn = await proxy(request("mau-a.localhost:3000", "/portal/sign-in", `__Host-iem_session=${TOKEN}`));
    expect(signIn.headers.get("x-middleware-next")).toBe("1");
    const both = await proxy(request("mau-a.localhost:3000", "/portal", `__Host-iem_session=${TOKEN}; __Host-iem_portal_session=${TOKEN}`));
    expect(both.headers.get("x-middleware-next")).toBe("1");
  });

  it("lets the portal through with a portal cookie, and the sign-in page without one", async () => {
    const res = await proxy(request("mau-a.localhost:3000", "/portal", `__Host-iem_portal_session=${TOKEN}`));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    const signIn = await proxy(request("mau-a.localhost:3000", "/portal/sign-in"));
    expect(signIn.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/staff", "/teacher/me"])("answers 403 on %s for someone signed in to the portal only", async (path) => {
    const res = await proxy(request("mau-a.localhost:3000", path, `__Host-iem_portal_session=${TOKEN}`));
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain(vi_messages.portalForbidden.title);
    expect(html).not.toMatch(/<form|<script/i);
  });

  it("answers 403 on staff route handlers for someone signed in to the portal only", async () => {
    const res = await proxy(request("mau-a.localhost:3000", "/api/import/files", `__Host-iem_portal_session=${TOKEN}`));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
    const staff = await proxy(
      request("mau-a.localhost:3000", "/api/import/files", `__Host-iem_session=${TOKEN}; __Host-iem_portal_session=${TOKEN}`),
    );
    expect(staff.headers.get("x-middleware-next")).toBe("1");
    const none = await proxy(request("mau-a.localhost:3000", "/api/import/files"));
    expect(none.headers.get("x-middleware-next")).toBe("1");
  });

  it("lets staff through even when the browser also holds a portal cookie", async () => {
    const res = await proxy(
      request("mau-a.localhost:3000", "/staff", `__Host-iem_session=${TOKEN}; __Host-iem_portal_session=${TOKEN}`),
    );
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/", "/login", "/staffroom", "/api/import/files", "/khong-co-trang-nay"])(
    "does not require a session for %s",
    async (path) => {
      const res = await proxy(request("mau-a.localhost:3000", path));
      expect(res.headers.get("x-middleware-next")).toBe("1");
    },
  );
});

describe("config.matcher", () => {
  // Compiled the way Next.js compiles it, so this tests the real regular expression.
  const [{ regexp }] = getMiddlewareMatchers(config.matcher, {});
  const runsProxy = (path: string) => new RegExp(regexp).test(path);

  it.each(["/api/health", "/api/health/ready", "/api/health/worker", "/api/metrics", "/favicon.ico", "/_next/static/chunks/main.js", "/_next/image"])(
    "skips %s",
    (path) => {
      expect(runsProxy(path)).toBe(false);
    },
  );

  it.each([
    "/",
    "/dang-nhap",
    "/api/healthz",
    "/api/health/x",
    "/api/health/ready/x",
    "/api/metrics/x",
    "/api/health-check",
    "/favicon.icoX",
    "/favicon.ico/x",
    "/_next/staticX",
    "/_next/imageX",
  ])("runs the proxy for %s", (path) => {
    expect(runsProxy(path)).toBe(true);
  });

  describe("dev-only pages (/dev)", () => {
    beforeEach(() => mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } }));

    it.each(["development", "test"])("serves them on a center when DEPLOY_ENV=%s", async (value) => {
      deployEnv.value = value;
      const res = await proxy(request("mau-a.localhost:3000", "/dev/outbox"));
      expect(res.headers.get("x-middleware-next")).toBe("1");
    });

    it.each(["staging", "production"])("answers not found when DEPLOY_ENV=%s", async (value) => {
      deployEnv.value = value;
      for (const path of ["/dev", "/dev/outbox", "/dev/outbox/x"]) {
        const res = await proxy(request("mau-a.localhost:3000", path));
        expect(new URL(res.headers.get("x-middleware-rewrite")!).pathname, path).toBe(NOT_FOUND_PATH);
      }
      // Look-alikes are ordinary paths.
      const other = await proxy(request("mau-a.localhost:3000", "/developer"));
      expect(other.headers.get("x-middleware-next")).toBe("1");
      deployEnv.value = "development";
    });
  });

  describe("the Zalo webhook and simulator (ADR 0028)", () => {
    const TOKEN = "a".repeat(43);
    const tenantSite = () => mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
    const rewritten = (res: Response) => new URL(res.headers.get("x-middleware-rewrite")!).pathname;

    it("serves the webhook on the root domain only", async () => {
      mockSite({ kind: "apex" });
      expect((await proxy(request("localhost:3000", "/api/webhooks/zalo"))).headers.get("x-middleware-next")).toBe("1");
      tenantSite();
      expect(rewritten(await proxy(request("mau-a.localhost:3000", "/api/webhooks/zalo")))).toBe(NOT_FOUND_PATH);
    });

    it.each(["development", "test", "staging"])("opens the simulator to a staff session when DEPLOY_ENV=%s", async (value) => {
      deployEnv.value = value;
      tenantSite();
      const res = await proxy(request("mau-a.localhost:3000", "/dev/zalo-inbound", `__Host-iem_session=${TOKEN}`));
      expect(res.headers.get("x-middleware-next")).toBe("1");
      const anonymous = await proxy(request("mau-a.localhost:3000", "/dev/zalo-inbound"));
      expect(anonymous.status).toBe(307);
      expect(new URL(anonymous.headers.get("location")!).pathname).toBe("/login");
      const parent = await proxy(request("mau-a.localhost:3000", "/dev/zalo-inbound", `__Host-iem_portal_session=${TOKEN}`));
      expect(parent.status).toBe(403);
      deployEnv.value = "development";
    });

    it("is not found in production, and the outbox stays closed on staging", async () => {
      tenantSite();
      deployEnv.value = "production";
      expect(rewritten(await proxy(request("mau-a.localhost:3000", "/dev/zalo-inbound", `__Host-iem_session=${TOKEN}`)))).toBe(NOT_FOUND_PATH);
      deployEnv.value = "staging";
      for (const path of ["/dev/outbox", "/dev/zalo-inbound-x"]) {
        expect(rewritten(await proxy(request("mau-a.localhost:3000", path, `__Host-iem_session=${TOKEN}`))), path).toBe(NOT_FOUND_PATH);
      }
      deployEnv.value = "development";
    });
  });
});

describe("the support host (ADR 0027 §4)", () => {
  beforeEach(() => vi.mocked(resolveSite).mockReset());
  const rewritten = (res: Response) => res.headers.get("x-middleware-rewrite")?.endsWith(NOT_FOUND_PATH) ?? false;
  const COOKIE = "__Host-iem_admin_session=x";

  it("serves only /admin/**, never cached or indexed", async () => {
    mockSite({ kind: "admin" });
    const res = await proxy(request("admin.localhost:3000", "/admin", COOKIE));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    for (const path of ["/login", "/staff", "/teacher", "/portal", "/l/abc", "/api/webhooks/zalo", "/dev/outbox", "/adminx", "/design-system"]) {
      expect(rewritten(await proxy(request("admin.localhost:3000", path, COOKIE))), path).toBe(true);
    }
  });

  it("sends / to /admin and anyone without the cookie to the sign-in page", async () => {
    mockSite({ kind: "admin" });
    expect((await proxy(request("admin.localhost:3000", "/"))).headers.get("location")).toBe("http://admin.localhost:3000/admin");
    for (const cookie of [undefined, "__Host-iem_session=x", "__Host-iem_portal_session=x"]) {
      const res = await proxy(request("admin.localhost:3000", "/admin", cookie));
      expect(res.headers.get("location")).toBe("http://admin.localhost:3000/admin/sign-in");
    }
    expect((await proxy(request("admin.localhost:3000", "/admin/sign-in"))).headers.get("x-middleware-next")).toBe("1");
    const setup = await proxy(request("admin.localhost:3000", "/admin/setup/token"));
    expect(setup.headers.get("x-middleware-next")).toBe("1");
    expect(setup.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("does not exist on any other host", async () => {
    for (const site of [{ kind: "apex" }, { kind: "tenant", tenant: { ...tenant, isActive: true } }, { kind: "suspended", tenant }] as Site[]) {
      for (const path of ["/admin", "/admin/sign-in", "/admin/setup/x"]) {
        mockSite(site);
        const res = await proxy(request("mau-a.localhost:3000", path, `${COOKIE}; __Host-iem_session=x`));
        expect(rewritten(res), `${site.kind} ${path}`).toBe(true);
      }
    }
  });

  it("gives the admin cookie no access to a center's pages", async () => {
    mockSite({ kind: "tenant", tenant: { ...tenant, isActive: true } });
    for (const path of ["/staff", "/teacher", "/portal"]) {
      const res = await proxy(request("mau-a.localhost:3000", path, COOKIE));
      expect(res.headers.get("location"), path).toMatch(/\/(login|portal\/sign-in)$/);
    }
  });
});
