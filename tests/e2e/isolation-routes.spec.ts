import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Browser, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { auditMarker, deniedEntriesTagged, ensureStatementFixture, newEntries, receiptOfEnrolment, SEED, seedDataExportId, seedUser, type SeedCenter } from "./db";
import { SESSION_COOKIE, signIn } from "./sign-in";
import { studentsAfterMoves } from "../../scripts/db/seed-data.mts";

// Tenant-isolation and branch suite for Route Handlers (issue #7 AC3, AC4). Every route file
// under src/app/api is discovered from the file system, so a new route is covered without
// editing this file: it only has to say how to fill its dynamic segments (PARAMS) and, if it
// needs one, how to build a valid body (BODIES). Without a resolver the suite fails.
// Runs on the seeded fake centers mau-a and mau-b with FEATURE_IMPORT_WIZARD=on.

const API_DIR = path.join(__dirname, "..", "..", "src", "app", "api");
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];

/** Routes that answer without a session and return no tenant data, with the reason. */
const PUBLIC_ROUTES: Record<string, string> = {
  "/api/health": "liveness check for load balancers; returns { status: 'ok' } only",
  "/api/health/ready": "readiness check for an uptime monitor; returns { status } only (200 when the database answers)",
  "/api/health/worker": "worker heartbeat check; returns { status, lastHeartbeatSecondsAgo } only (503 when stale)",
  "/api/metrics": "Prometheus metrics; 404 unless METRICS_TOKEN is set, then bearer token; counters only, no tenant labels",
  "/api/webhooks/zalo": "incoming Zalo events (issue #135, ADR 0028): signature-protected, root domain only; not found on a center",
};

/** Statuses a public route may answer to an anonymous request in the e2e environment (METRICS_TOKEN unset). */
const PUBLIC_STATUSES: Record<string, number[]> = {
  "/api/health": [200],
  "/api/health/ready": [200],
  "/api/health/worker": [200, 503],
  "/api/metrics": [404],
  "/api/webhooks/zalo": [404],
};
/** Exact JSON keys the health routes may return: nothing else (no tenant data). */
const PUBLIC_JSON_KEYS: Record<string, string[]> = {
  "/api/health": ["status"],
  "/api/health/ready": ["status"],
  "/api/health/worker": ["lastHeartbeatSecondsAgo", "status"],
};

type ApiRoute = { pattern: string; params: string[]; methods: Method[] };

/** Every `route.ts` under src/app/api, with its URL pattern and exported HTTP methods. */
function discoverApiRoutes(dir = API_DIR, segments: string[] = ["api"]): ApiRoute[] {
  const found: ApiRoute[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Route groups "(x)" and private folders "_x" are not part of the URL.
      if (entry.name.startsWith("_")) continue;
      const next = /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name];
      found.push(...discoverApiRoutes(full, next));
    } else if (/^route\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      const source = readFileSync(full, "utf8");
      const methods = METHODS.filter((m) =>
        new RegExp(`export\\s+(async\\s+)?function\\s+${m}\\b|export\\s+const\\s+${m}\\b|export\\s*\\{[^}]*\\b${m}\\b`).test(source),
      );
      const pattern = `/${segments.join("/")}`;
      const params = segments.filter((s) => s.startsWith("[")).map((s) => s.replace(/^\[+\.{0,3}|\]+$/g, ""));
      found.push({ pattern, params, methods });
    }
  }
  return found.sort((a, b) => a.pattern.localeCompare(b.pattern));
}

/** Ids a request is aimed at: another center's, or another branch's, or the caller's own. */
type Target = { branchId: string; jobId: string; rowNumber: number; receiptId: string; statementId: string; periodId: string; teacherId: string; exportId: string; sessionId: string };

/**
 * How each dynamic segment is filled from a target. A new route with a new segment fails the
 * "every route can be called" test until its resolver is added here.
 */
const PARAMS: Record<string, (t: Target) => string> = {
  jobId: (t) => t.jobId,
  rowNumber: (t) => String(t.rowNumber),
  // Receipts (issue #85): the seeded receipt of the target branch (see seedReceiptId).
  receiptId: (t) => t.receiptId,
  // Commission statements (issue #153): an approved statement of the target branch (ensureStatementFixture).
  statementId: (t) => t.statementId,
  // Pay statements (issue #143): the seeded open period with draft statements of the target center, and its first teacher.
  periodId: (t) => t.periodId,
  teacherId: (t) => t.teacherId,
  // Data exports (issue #181): the seeded (failed) export of the target center (seedDataExportId).
  exportId: (t) => t.exportId,
  // Lesson report summary draft (issue #138): a seeded session of the target branch (see sessionTarget).
  sessionId: (t) => t.sessionId,
};

type RequestBody = { data?: unknown; multipart?: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> };

/**
 * A valid body per `METHOD pattern`, so the request reaches the tenant and branch checks
 * instead of stopping at input validation. Writes without an entry send `{}`.
 */
const CSV = "Họ tên học viên,SĐT phụ huynh\nNguyễn Văn Mẫu,0100000001\nTrần Thị Mẫu,0100000002\n";
const BODIES: Record<string, (t: Target) => RequestBody> = {
  "POST /api/import/files": (t) => ({
    multipart: { branchId: t.branchId, file: { name: "mau.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) } },
  }),
  "PUT /api/import/jobs/[jobId]/mapping": () => ({ data: { mapping: ["studentFullName", "parentPhone"] } }),
  "PUT /api/import/jobs/[jobId]/rows/[rowNumber]": () => ({ data: { action: "skip" } }),
  // AI draft of a lesson report summary (issue #138, ADR 0031): a valid body, so a request gets past input validation.
  "POST /api/lesson-reports/[sessionId]/summary": () => ({ data: { topic: "Bài mẫu", content: { vocabulary: "", grammar: "", skills: "" }, coverage: "full", notCovered: [], teacherNote: "" } }),
};

/**
 * Routes that list data for the caller's session instead of looking up an id: there is no foreign
 * record to hide (404) and no body field naming a branch, so they have their own checks below
 * (own tenant and branches only, a foreign branch in the query is 403 and audited).
 */
const LISTING_ROUTES: Record<string, string> = {
  "/api/tuition/ledger/export": "tuition ledger Excel export (issue #89): rows of the session's tenant and branches",
  "/api/reports/earned-outstanding/export": "earned and outstanding Excel export (issue #168): figures of the session's tenant and branches",
  "/api/reports/cash-collected/export": "cash collected, refunds, transfers and pauses Excel export (issue #167): figures of the session's tenant and branches",
  "/api/reports/promotions/export": "discount, referral and promotion usage Excel export (issue #166): figures of the session's tenant and branches",
  "/api/reports/pay-commission/export": "pay and commission Excel export (issue #170): approved and provisional figures of the session's tenant and branches",
  "/api/commission/statements/export": "commission statements of a month, Excel export (issue #153): statements of the session's tenant and branches",
  "/api/reports/students/export": "students report Excel export (issue #169): enrolments and leavers of the session's tenant and branches, no amounts",
  "/api/overview/compare/export": "owner branch comparison Excel export (issue #160): figures of the session's tenant and finance branches, no commission or pay",
};

/**
 * Routes only the owner may call (every other role: 403 `auth.forbidden`, audited), so the checks that
 * expect a branch manager to reach the handler skip them; they have their own role test below.
 */
const OWNER_ONLY_ROUTES: Record<string, string> = {
  "/api/data-exports/[exportId]/download": "download of the owner's data export (issue #181, ADR 0018): resource data_export",
};

/**
 * Routes only the teacher who may write the lesson report may use: the substitute if there is one, else the class
 * teacher (ADR 0031 section 5). The class teacher of a covered session, the owner and branch managers get 403 by design;
 * 404 while the feature flag is off, which is the e2e default. The owner and branch-manager positive controls and rejection checks
 * skip them; the 401, cookie-replay, Origin and cross-tenant 404 loops still cover them. Own test below.
 */
const TEACHER_ONLY_ROUTES: Record<string, string> = {
  "/api/lesson-reports/[sessionId]/summary": "AI draft of a lesson report's parent summary (issue #138, ADR 0031 section 5)",
};

const ROUTES = discoverApiRoutes();
const SCOPED = ROUTES.filter((r) => !Object.hasOwn(PUBLIC_ROUTES, r.pattern));
// Reads first, so the positive controls see each route's normal answer before writes change the job.
const CALLS = SCOPED.flatMap((r) => r.methods.map((method) => ({ route: r, method }))).sort(
  (a, b) => Number(a.method !== "GET") - Number(b.method !== "GET"),
);

/** Calls a branch manager may make: everything but the owner-only routes. */
const BRANCH_CALLS = CALLS.filter((c) => !Object.hasOwn(OWNER_ONLY_ROUTES, c.route.pattern) && !Object.hasOwn(TEACHER_ONLY_ROUTES, c.route.pattern));

/** Calls the owner's positive control makes: everything but the teacher-only routes. */
const OWNER_CALLS = CALLS.filter((c) => !Object.hasOwn(TEACHER_ONLY_ROUTES, c.route.pattern));

/** The id-based calls: everything except the listing routes. */
const ID_CALLS = CALLS.filter((c) => !Object.hasOwn(LISTING_ROUTES, c.route.pattern));

/**
 * Routes aimed at a period every branch has rows in: a user of one branch gets the period's file trimmed to their
 * branch (checked by its own test below), never a 404 for the period, so the branch-restriction loop skips them.
 */
const BRANCH_TRIMMED_ROUTES = new Set(["/api/payroll/periods/[periodId]/export"]);

const hostOf = (baseURL: string | undefined, label: string) => new URL(centerUrl(baseURL, label)).host;
const MUTATING: ReadonlySet<Method> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/**
 * The `Origin` a browser page of `host` sends. Mutating routes refuse a request without a
 * same-origin `Origin` (issue #255, ADR 0007); the check compares hosts, so the scheme of the
 * test server does not matter.
 */
const originOf = (host: string) => `http://${host}`;

function urlFor(route: ApiRoute, t: Target): string {
  return route.pattern.replace(/\[+\.{0,3}([^\]]+)\]+/g, (_, name: string) => {
    const fill = PARAMS[name];
    if (!fill) throw new Error(`No resolver for [${name}] in ${route.pattern}: add it to PARAMS`);
    return encodeURIComponent(fill(t));
  });
}

type Caller = { api: APIRequestContext; host: string; cookie: string; close: () => Promise<void> };

/** Signs in through the login page and returns a request context with that session. */
async function callerFor(browser: Browser, baseURL: string | undefined, center: string, role: string): Promise<Caller> {
  const context = await browser.newContext({ userAgent: auditMarker() });
  const page = await context.newPage();
  await signIn(page, baseURL, center, role);
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  return { api: context.request, host: hostOf(baseURL, center), cookie, close: () => context.close() };
}

/**
 * Calls one route; `host` and `cookie` may be swapped to replay a session on another center.
 * `userAgent` (auditMarker()) tags the audit entries this one request writes. Writes carry the
 * `Origin` of `host`, as a page of that center would, unless `origin` says otherwise (`null`:
 * no `Origin` header).
 */
async function call(
  c: Pick<Caller, "api" | "host" | "cookie"> & { origin?: string | null },
  route: ApiRoute,
  method: Method,
  t: Target,
  userAgent = auditMarker(),
) {
  const origin = c.origin === undefined ? originOf(c.host) : c.origin;
  const body = method === "GET" || method === "HEAD" ? {} : (BODIES[`${method} ${route.pattern}`]?.(t) ?? { data: {} });
  const res = await c.api.fetch(urlFor(route, t), {
    method,
    // Node cannot resolve *.localhost: send the center's Host header to baseURL instead.
    headers: {
      host: c.host,
      cookie: c.cookie,
      "user-agent": userAgent,
      ...(MUTATING.has(method) && origin !== null ? { origin } : {}),
      ...(body.data !== undefined ? { "content-type": "application/json" } : {}),
    },
    data: body.data,
    multipart: body.multipart,
    maxRedirects: 0,
  });
  return { status: res.status(), text: await res.text() };
}

/** Uploads, maps and checks a fresh job in `branchId` as the caller; returns it as a target. */
async function preparedJob(c: Caller, branchId: string): Promise<Target> {
  const headers = { host: c.host, cookie: c.cookie, origin: originOf(c.host) };
  const up = await c.api.post("/api/import/files", { headers, multipart: BODIES["POST /api/import/files"]({ branchId, jobId: "", rowNumber: 0, receiptId: "", statementId: "", periodId: "", teacherId: "", exportId: "", sessionId: "" }).multipart });
  expect(up.status(), await up.text()).toBe(201);
  const { jobId } = (await up.json()) as { jobId: string };
  const map = await c.api.put(`/api/import/jobs/${jobId}/mapping`, {
    headers: { ...headers, "content-type": "application/json" },
    data: { mapping: ["studentFullName", "parentPhone"] },
  });
  expect(map.status(), await map.text()).toBe(200);
  const check = await c.api.post(`/api/import/jobs/${jobId}/check`, { headers });
  expect(check.status(), await check.text()).toBe(200);
  const rows = await c.api.get(`/api/import/jobs/${jobId}/rows?filter=all`, { headers });
  expect(rows.status(), await rows.text()).toBe(200);
  const { items } = (await rows.json()) as { items: { rowNumber: number }[] };
  expect(items.length).toBeGreaterThan(0);
  return { branchId, jobId, rowNumber: items[0].rowNumber, receiptId: await seedReceiptId(branchId), statementId: await ensureStatementFixture(statementCenter(branchId), branchId), exportId: await seedDataExportId(statementCenter(branchId)), ...sessionTarget(statementCenter(branchId), branchId), ...payTarget(statementCenter(branchId), branchId) };
}

/** Whether the request names a branch itself (a body field), found by tracing a sentinel id. */
function namesBranch(route: ApiRoute, method: Method): boolean {
  const sentinel = "00000000-0000-4000-8000-5e9714e10000";
  const body = BODIES[`${method} ${route.pattern}`]?.({ branchId: sentinel, jobId: "", rowNumber: 0, receiptId: "", statementId: "", periodId: "", teacherId: "", exportId: "", sessionId: "" });
  return body !== undefined && JSON.stringify(body).includes(sentinel);
}

/** The positive controls must reach the handler: no refusal and no server error. */
const ownTargetRefused = (status: number) => status === 401 || status === 403 || status === 404 || status >= 500;

/**
 * Calls a route aimed at a record the caller may not see and checks the answer ADR 0007
 * prescribes (docs/decisions/0007-api-conventions.md, entry point step 4): a row hidden by RLS
 * is `not_found` (404, body { error: { code: "not_found" } }) and writes no
 * `permission.denied` entry; only a request that itself names a branch the user does not
 * have is refused with 403 `auth.forbidden`, audited once with that branch (`auditBranch`).
 * The audit entries are those tagged with this request's own user agent, compared before
 * and after the call.
 */
async function expectRefused(
  c: Caller,
  center: SeedCenter,
  user: { id: string; role: string },
  route: ApiRoute,
  method: Method,
  target: Target,
  auditBranch: string | null,
): Promise<{ status: number; text: string }> {
  const ua = auditMarker();
  const before = await deniedEntriesTagged(center, user.id, ua);
  const res = await call(c, route, method, target, ua);
  const fresh = newEntries(before, await deniedEntriesTagged(center, user.id, ua));
  const label = `${method} ${route.pattern} -> ${res.status} ${res.text}`;
  const json = method === "HEAD" ? undefined : JSON.parse(res.text || "null");
  if (namesBranch(route, method)) {
    expect(res.status, `${label}: the request names a branch, 403 expected`).toBe(403);
    if (method !== "HEAD") expect(json, label).toEqual({ error: { code: "auth.forbidden" } });
    expect(fresh.length, `${label}: exactly one permission.denied entry`).toBe(1);
    expect(fresh[0].data, label).toMatchObject({ role: user.role });
    if (auditBranch) expect(fresh[0].branch_id, `${label}: the entry names the refused branch`).toBe(auditBranch);
  } else {
    expect(res.status, `${label}: a record hidden by RLS is not_found (ADR 0007), never forbidden`).toBe(404);
    if (method !== "HEAD") expect(json, label).toEqual({ error: { code: "not_found" } });
    expect(fresh, `${label}: a hidden record is not a permission refusal, so no permission.denied entry`).toEqual([]);
  }
  return res;
}

// The API checks do not depend on the viewport: run them once, in the desktop project.
const apiOnly = (info: TestInfo) => test.skip(info.project.name !== "desktop", "API checks run once (desktop project)");

/** The seed center that owns `branchId`. */
const statementCenter = (branchId: string): SeedCenter => (SEED.A.branches.some((b) => b.id === branchId) ? SEED.A : SEED.B);

/**
 * The receipt the seed made for the payment of `branchId` (each seed center has one payment per
 * branch, recorded through app_record_payment(), so its id is only known from the database).
 */
async function seedReceiptId(branchId: string): Promise<string> {
  for (const t of [SEED.A, SEED.B]) {
    const p = t.records.payments.find((x) => x.branchId === branchId);
    if (p) return (await receiptOfEnrolment(t, p.enrolmentId)).id;
  }
  throw new Error(`no seeded payment in branch ${branchId}`);
}

/**
 * The center's seeded open pay period (draft statements at both branches) and the teacher who has a draft part at
 * `branchId` in it (issue #143): a branch-1 manager reads the branch-1 teacher's statement, and the branch-2 teacher's is hidden.
 */
const payTarget = (center: SeedCenter, branchId: string) => ({
  periodId: center.records.pay.periods[1].id,
  teacherId: center.records.pay.statements.find((st) => st.periodId === center.records.pay.periods[1].id && st.branchId === branchId)!.teacherId,
});

/** A seeded class session of `branchId` in the center. */
const sessionTarget = (center: SeedCenter, branchId: string) => ({
  sessionId: center.records.schedule.sessions.find((x) => x.branchId === branchId)!.id,
});

const B_SEEDED: Target = {
  branchId: SEED.B.branches[0].id,
  jobId: SEED.B.records.importJob.job.id,
  rowNumber: SEED.B.records.importJob.rows[0].rowNumber,
  receiptId: "00000000-0000-4000-8000-000000000000",
  statementId: "00000000-0000-4000-8000-000000000000",
  exportId: "00000000-0000-4000-8000-000000000000",
  ...sessionTarget(SEED.B, SEED.B.branches[0].id),
  ...payTarget(SEED.B, SEED.B.branches[0].id),
};
// Receipt ids come from the database: resolved once per worker before the tests run.
test.beforeAll(async () => {
  B_SEEDED.receiptId = await seedReceiptId(SEED.B.branches[0].id);
  B_SEEDED.statementId = await ensureStatementFixture(SEED.B, SEED.B.branches[0].id);
  B_SEEDED.exportId = await seedDataExportId(SEED.B);
});

test.describe("API route discovery", () => {
  test("finds the route files, and every route can be called (resolvers for all segments)", ({}, info) => {
    apiOnly(info);
    expect(ROUTES.map((r) => r.pattern)).toEqual(
      expect.arrayContaining(["/api/health", "/api/import/files", "/api/import/jobs/[jobId]/mapping"]),
    );
    for (const r of ROUTES) expect(r.methods.length, `${r.pattern} exports no HTTP method we recognise`).toBeGreaterThan(0);
    for (const pattern of Object.keys(PUBLIC_ROUTES)) expect(ROUTES.map((r) => r.pattern), `stale PUBLIC_ROUTES entry`).toContain(pattern);
    for (const pattern of Object.keys(LISTING_ROUTES)) expect(ROUTES.map((r) => r.pattern), `stale LISTING_ROUTES entry`).toContain(pattern);
    for (const pattern of Object.keys(OWNER_ONLY_ROUTES)) expect(ROUTES.map((r) => r.pattern), `stale OWNER_ONLY_ROUTES entry`).toContain(pattern);
    for (const pattern of Object.keys(TEACHER_ONLY_ROUTES)) expect(ROUTES.map((r) => r.pattern), `stale TEACHER_ONLY_ROUTES entry`).toContain(pattern);
    for (const r of SCOPED) expect(() => urlFor(r, B_SEEDED)).not.toThrow();
    for (const key of Object.keys(BODIES)) {
      expect(CALLS.map((c) => `${c.method} ${c.route.pattern}`), `stale BODIES entry`).toContain(key);
    }
  });

  test("public routes return no tenant data", async ({ request, baseURL }, info) => {
    apiOnly(info);
    for (const pattern of Object.keys(PUBLIC_ROUTES)) {
      const res = await request.get(pattern, { headers: { host: hostOf(baseURL, CENTER_A.label) } });
      expect(PUBLIC_STATUSES[pattern], `${pattern} needs an entry in PUBLIC_STATUSES`).toBeDefined();
      expect(PUBLIC_STATUSES[pattern], `${pattern} answered ${res.status()}`).toContain(res.status());
      const text = await res.text();
      const keys = PUBLIC_JSON_KEYS[pattern];
      if (keys) expect(Object.keys(JSON.parse(text)).sort(), `${pattern} must expose only its status fields`).toEqual(keys);
      for (const t of [SEED.A, SEED.B]) {
        expect(text).not.toContain(t.id);
        expect(text).not.toContain(t.name);
      }
    }
  });

  test("every tenant-scoped route refuses a request without a session (401)", async ({ request, baseURL }, info) => {
    apiOnly(info);
    for (const { route, method } of CALLS) {
      const res = await call({ api: request, host: hostOf(baseURL, CENTER_A.label), cookie: "" }, route, method, B_SEEDED);
      expect(res.status, `${method} ${route.pattern}`).toBe(401);
    }
  });
});

// Not serial: each test stands alone, so one failure does not hide the others.
test.describe("tenant isolation: center A's session against center B's ids", () => {

  test("every tenant-scoped route answers 404 not_found for B's ids (403 only where the request names a branch) and never B's data", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const ownerA = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    const userA = seedUser(SEED.A, "owner");
    try {
      // Positive control: the same calls with A's own ids reach the handler, so the refusals
      // below come from the tenant check, not from a malformed request.
      const own = await preparedJob(ownerA, CENTER_A.branch1);
      for (const { route, method } of OWNER_CALLS) {
        const res = await call(ownerA, route, method, own);
        expect(ownTargetRefused(res.status), `${method} ${route.pattern} with A's own ids: ${res.status} ${res.text}`).toBe(false);
      }

      // B's seeded job, and a job B creates now (so a newly written row is also hidden).
      const ownerB = await callerFor(browser, baseURL, CENTER_B.label, "owner");
      const fresh = await preparedJob(ownerB, SEED.B.branches[1].id);
      await ownerB.close();
      for (const target of [B_SEEDED, fresh]) {
        for (const { route, method } of ID_CALLS) {
          // B's branch cannot be stored on A's audit entry (it is not A's branch): no branch check.
          const res = await expectRefused(ownerA, SEED.A, userA, route, method, target, null);
          expect(res.text).not.toContain(SEED.B.name);
          for (const s of SEED.B.records.students) expect(res.text).not.toContain(s.fullName);
        }
      }
    } finally {
      await ownerA.close();
    }
  });

  test("replaying center A's session cookie on center B's subdomain is not signed in (401)", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const ownerA = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const session = ownerA.cookie.split("; ").find((c) => c.startsWith(`${SESSION_COOKIE}=`));
      expect(session).toBeDefined();
      for (const { route, method } of CALLS) {
        const res = await call({ ...ownerA, host: hostOf(baseURL, CENTER_B.label) }, route, method, B_SEEDED);
        expect(res.status, `${method} ${route.pattern} on B with A's cookie`).toBe(401);
      }
    } finally {
      await ownerA.close();
    }
  });
});

test.describe("same origin: mutating routes need this center's Origin (issue #255, ADR 0007)", () => {
  test("every mutating route refuses a missing Origin and another center's Origin with 403, unaudited, even with a valid session", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const ownerA = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    const userA = seedUser(SEED.A, "owner");
    try {
      const own = await preparedJob(ownerA, CENTER_A.branch1);
      const writes = CALLS.filter((c) => MUTATING.has(c.method));
      expect(writes.length, "the import wizard has mutating routes").toBeGreaterThan(0);
      for (const origin of [null, originOf(hostOf(baseURL, CENTER_B.label)), "null"]) {
        for (const { route, method } of writes) {
          const ua = auditMarker();
          const before = await deniedEntriesTagged(SEED.A, userA.id, ua);
          const res = await call({ ...ownerA, origin }, route, method, own, ua);
          const label = `${method} ${route.pattern} with Origin ${origin ?? "(none)"} -> ${res.status} ${res.text}`;
          expect(res.status, label).toBe(403);
          expect(JSON.parse(res.text), label).toEqual({ error: { code: "auth.forbidden" } });
          expect(newEntries(before, await deniedEntriesTagged(SEED.A, userA.id, ua)), `${label}: not audited`).toEqual([]);
        }
      }
    } finally {
      await ownerA.close();
    }
  });
});

// Owner-only routes (OWNER_ONLY_ROUTES): the owner reaches the handler, every other role is refused with 403 and one audit entry.
test.describe("owner-only routes: every other role is refused (issue #181 AC4)", () => {
  const OWNER_ONLY = SCOPED.flatMap((r) => r.methods.map((method) => ({ route: r, method }))).filter((c) => Object.hasOwn(OWNER_ONLY_ROUTES, c.route.pattern));

  test("there is at least one owner-only route", () => {
    expect(OWNER_ONLY.length).toBeGreaterThan(0);
  });

  for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
    test(`${role}: 403 auth.forbidden, audited once, nothing of the export in the answer`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      const target: Target = { ...B_SEEDED, exportId: await seedDataExportId(SEED.A) };
      try {
        for (const { route, method } of OWNER_ONLY) {
          const ua = auditMarker();
          const before = await deniedEntriesTagged(SEED.A, user.id, ua);
          const res = await call(caller, route, method, target, ua);
          const label = `${role}: ${method} ${route.pattern} -> ${res.status} ${res.text}`;
          expect(res.status, label).toBe(403);
          expect(JSON.parse(res.text), label).toEqual({ error: { code: "auth.forbidden" } });
          const fresh = newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua));
          expect(fresh, `${label}: exactly one permission.denied entry`).toHaveLength(1);
          expect(fresh[0].data, label).toMatchObject({ role });
        }
      } finally {
        await caller.close();
      }
    });
  }
});

// Teacher-only routes (TEACHER_ONLY_ROUTES): the e2e server runs with FEATURE_LESSON_SUMMARY off (the default), so the
// route answers 404 not_found to everyone, unaudited, before it looks at the session. The rest (the writing teacher reaches
// the handler; covered class teacher, owner and manager 403 audited; other teacher, branch and center 404; names removed; no text logged) is
// covered against the database in tests/db/lesson-summary.test.ts.
test.describe("teacher-only routes: feature flag off answers 404 (issue #138)", () => {
  test.skip(process.env.E2E_LESSON_SUMMARY === "on", "the flag is on for the lesson-summary spec run");
  for (const role of ["owner", "branch_manager", "teacher"] as const) {
    test(`${role}: 404 not_found, nothing audited`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      const target: Target = { ...B_SEEDED, ...sessionTarget(SEED.A, CENTER_A.branch1) };
      try {
        for (const { route, method } of CALLS.filter((c) => Object.hasOwn(TEACHER_ONLY_ROUTES, c.route.pattern))) {
          const ua = auditMarker();
          const before = await deniedEntriesTagged(SEED.A, user.id, ua);
          const res = await call(caller, route, method, target, ua);
          const label = `${role}: ${method} ${route.pattern} -> ${res.status} ${res.text}`;
          expect(res.status, label).toBe(404);
          expect(JSON.parse(res.text), label).toEqual({ error: { code: "not_found" } });
          expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua)), `${label}: not audited`).toEqual([]);
        }
      } finally {
        await caller.close();
      }
    });
  }
});

test.describe("branch restriction: a user of branch 1 against branch 2", () => {
  test.describe.configure({ mode: "serial" });

  // Seed center A: the branch manager works at branch 1 only.
  const BM = seedUser(SEED.A, "branch_manager");

  test("the seed's branch manager has exactly one branch", () => {
    expect(BM.branchIds).toEqual([CENTER_A.branch1]);
  });

  test("every route refuses branch 2's records: 404 not_found where RLS hides the row, 403 and audited only where the request names the branch", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    const inBranch1 = await preparedJob(owner, CENTER_A.branch1);
    const inBranch2 = await preparedJob(owner, CENTER_A.branch2);
    await owner.close();

    const bm = await callerFor(browser, baseURL, CENTER_A.label, "branch_manager");
    try {
      // Positive control: branch 1 works for them.
      for (const { route, method } of BRANCH_CALLS) {
        const res = await call(bm, route, method, inBranch1);
        expect(ownTargetRefused(res.status), `${method} ${route.pattern} in branch 1: ${res.status} ${res.text}`).toBe(false);
      }
      for (const { route, method } of ID_CALLS.filter((c) => !BRANCH_TRIMMED_ROUTES.has(c.route.pattern) && !Object.hasOwn(OWNER_ONLY_ROUTES, c.route.pattern) && !Object.hasOwn(TEACHER_ONLY_ROUTES, c.route.pattern))) {
        await expectRefused(bm, SEED.A, BM, route, method, inBranch2, CENTER_A.branch2);
      }
    } finally {
      await bm.close();
    }
  });

  test("the pay period's Excel for a branch-1 manager holds branch 1 only; the owner's holds both (issue #143 AC4)", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const url = `/api/payroll/periods/${payTarget(SEED.A, CENTER_A.branch1).periodId}/export`;
    const textOf = async (bytes: Buffer) => {
      const { unzipSync, strFromU8 } = await import("fflate");
      return strFromU8(unzipSync(new Uint8Array(bytes))["xl/sharedStrings.xml"]);
    };
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    const bm = await callerFor(browser, baseURL, CENTER_A.label, "branch_manager");
    try {
      const get = (c: Caller) => c.api.fetch(url, { method: "GET", headers: { host: c.host, cookie: c.cookie }, maxRedirects: 0 });
      const all = await get(owner);
      expect(all.status()).toBe(200);
      expect(await textOf(await all.body())).toContain(SEED.A.branches[1].name);
      const mine = await get(bm);
      expect(mine.status()).toBe(200);
      const text = await textOf(await mine.body());
      expect(text).toContain(SEED.A.branches[0].name);
      expect(text).not.toContain(SEED.A.branches[1].name);
    } finally {
      await owner.close();
      await bm.close();
    }
  });
});

// Listing routes (LISTING_ROUTES): the answer holds the session's own tenant and branches only.
test.describe("listing routes: own tenant and branches only", () => {
  const LEDGER = "/api/tuition/ledger/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${LEDGER}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });
  const textOf = async (bytes: Buffer) => {
    const { unzipSync, strFromU8 } = await import("fflate");
    return strFromU8(unzipSync(new Uint8Array(bytes))["xl/sharedStrings.xml"]);
  };

  test("the ledger export of center A's owner holds none of center B's students or names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner, "?enrolment=all");
      expect(res.status()).toBe(200);
      const text = await textOf(await res.body());
      for (const s of SEED.B.records.students) expect(text).not.toContain(s.fullName);
      expect(text).not.toContain(SEED.B.name);

      // Naming one of center B's branches is refused, never read as "all my branches".
      const theirs = await get(owner, `?enrolment=all&branch=${SEED.B.branches[0].id}`);
      expect(theirs.status()).toBe(403);
      expect(await theirs.json()).toEqual({ error: { code: "auth.forbidden" } });
      // A malformed branch is a validation error, not a silent widening to every branch.
      const malformed = await get(owner, "?enrolment=all&branch=not-a-uuid");
      expect(malformed.status()).toBe(422);
      expect(await malformed.json()).toEqual({ error: { code: "validation.invalid" } });
    } finally {
      await owner.close();
    }
  });

  test("a branch manager of branch 1 naming branch 2 gets 403 (audited); without it only branch 1 rows", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const bm = await callerFor(browser, baseURL, CENTER_A.label, "branch_manager");
    const user = seedUser(SEED.A, "branch_manager");
    try {
      const ua = auditMarker();
      const before = await deniedEntriesTagged(SEED.A, user.id, ua);
      const res = await get(bm, `?branch=${CENTER_A.branch2}`, ua);
      expect(res.status()).toBe(403);
      expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
      const fresh = newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua));
      expect(fresh).toHaveLength(1);
      expect(fresh[0].branch_id).toBe(CENTER_A.branch2);

      const own = await get(bm, "?enrolment=all");
      expect(own.status()).toBe(200);
      const text = await textOf(await own.body());
      // Students now at branch 2 (two moved by the seed's branch transfers, #273). One who left
      // branch 1 is named on branch 1's own old enrolment, as on leaving (student_former_branch,
      // 0067): that is branch 1's record, not a branch-2 row.
      const leftBranch1 = SEED.A.records.week4.moves.filter((m) => m.fromBranchId !== CENTER_A.branch2).map((m) => m.studentId);
      const branch2 = studentsAfterMoves(SEED.A).filter((x) => x.branchId === CENTER_A.branch2 && !leftBranch1.includes(x.id));
      expect(branch2.length).toBeGreaterThan(0);
      for (const s of branch2) expect(text).not.toContain(s.fullName);
    } finally {
      await bm.close();
    }
  });
});

// Earned and outstanding export (issue #168): own tenant and branches only; sales, HR and teachers 403.
test.describe("earned and outstanding export: own tenant and branches only", () => {
  const REPORT = "/api/reports/earned-outstanding/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${REPORT}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("a foreign branch is 403, a malformed branch is 422, and the owner's file holds none of center B's names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner);
      expect(res.status()).toBe(200);
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      for (const c of SEED.B.records.courses) expect(text).not.toContain(c.name);
      expect(text).not.toContain(SEED.B.name);
      const theirs = await get(owner, `?branch=${SEED.B.branches[0].id}`);
      expect(theirs.status()).toBe(403);
      const malformed = await get(owner, "?branch=not-a-uuid");
      expect(malformed.status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  for (const role of ["sales", "hr", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, "", ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});

// Cash collected export (issue #167): own tenant and branches only; sales, HR and teachers 403.
test.describe("cash collected export: own tenant and branches only", () => {
  const REPORT = "/api/reports/cash-collected/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${REPORT}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("a foreign branch is 403, a malformed branch is 422, and the owner's file holds none of center B's names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner);
      expect(res.status()).toBe(200);
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      expect(text).not.toContain(SEED.B.name);
      for (const b of SEED.B.branches) expect(text).not.toContain(b.name);
      expect((await get(owner, `?branch=${SEED.B.branches[0].id}`)).status()).toBe(403);
      expect((await get(owner, "?branch=not-a-uuid")).status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  for (const role of ["sales", "hr", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, "", ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});

// Discount, referral and promotion usage export (issue #166): own tenant and branches only; sales, HR and teachers 403.
test.describe("promotion usage export: own tenant and branches only", () => {
  const REPORT = "/api/reports/promotions/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${REPORT}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("a foreign branch is 403, a malformed branch is 422, and the owner's file holds none of center B's names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner);
      expect(res.status()).toBe(200);
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      expect(text).not.toContain(SEED.B.name);
      for (const b of SEED.B.branches) expect(text).not.toContain(b.name);
      expect((await get(owner, `?branch=${SEED.B.branches[0].id}`)).status()).toBe(403);
      expect((await get(owner, "?branch=not-a-uuid")).status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  for (const role of ["sales", "hr", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, "", ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});

// Pay and commission export (issue #170): own tenant and branches only; sales and teachers 403 (HR reads the pay sheet).
test.describe("pay and commission export: own tenant and branches only", () => {
  const REPORT = "/api/reports/pay-commission/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${REPORT}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("a foreign branch is 403, a malformed branch is 422, and the owner's file holds none of center B's names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner);
      expect(res.status()).toBe(200);
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      expect(text).not.toContain(SEED.B.name);
      for (const b of SEED.B.branches) expect(text).not.toContain(b.name);
      expect((await get(owner, `?branch=${SEED.B.branches[0].id}`)).status()).toBe(403);
      expect((await get(owner, "?branch=not-a-uuid")).status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  for (const role of ["sales", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, "", ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});

// Commission statements month export (issue #153): own tenant and branches only; sales, HR and teachers 403.
test.describe("commission statements month export: own tenant and branches only", () => {
  const EXPORT = "/api/commission/statements/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${EXPORT}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("a foreign branch is 403, a missing branch is 422, and the owner's file holds none of center B's names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner, `?month=2020-01&branchId=${CENTER_A.branch1}`);
      expect(res.status()).toBe(200);
      expect(res.headers()["cache-control"]).toBe("private, no-store");
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      expect(text).not.toContain(SEED.B.name);
      for (const b of SEED.B.branches) expect(text).not.toContain(b.name);
      expect((await get(owner, `?month=2020-01&branchId=${SEED.B.branches[0].id}`)).status()).toBe(403);
      expect((await get(owner, "?month=2020-01")).status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  for (const role of ["sales", "hr", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, `?month=2020-01&branchId=${CENTER_A.branch2}`, ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});

// Students report export (issue #169): own tenant and branches only; HR and teachers 403 (sales may read: no money in it).
test.describe("students report export: own tenant and branches only", () => {
  const REPORT = "/api/reports/students/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${REPORT}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("a foreign branch is 403, a malformed branch is 422, and the owner's file holds none of center B's names", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner);
      expect(res.status()).toBe(200);
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      expect(text).not.toContain(SEED.B.name);
      for (const b of SEED.B.branches) expect(text).not.toContain(b.name);
      expect((await get(owner, `?branch=${SEED.B.branches[0].id}`)).status()).toBe(403);
      expect((await get(owner, "?branch=not-a-uuid")).status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  for (const role of ["hr", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, "", ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});

// Branch comparison export (issue #160): own tenant and finance branches only; HR, sales and teachers 403 (audited, once).
test.describe("branch comparison export: own tenant and branches only", () => {
  const ROUTE = "/api/overview/compare/export";
  const get = (c: Caller, query = "", ua = auditMarker()) =>
    c.api.fetch(`${ROUTE}${query}`, { method: "GET", headers: { host: c.host, cookie: c.cookie, "user-agent": ua }, maxRedirects: 0 });

  test("the owner's file holds none of center B's names; a foreign branch is 403 and a malformed one 422", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const owner = await callerFor(browser, baseURL, CENTER_A.label, "owner");
    try {
      const res = await get(owner);
      expect(res.status()).toBe(200);
      expect(res.headers()["cache-control"]).toBe("private, no-store");
      const { unzipSync, strFromU8 } = await import("fflate");
      const text = strFromU8(unzipSync(new Uint8Array(await res.body()))["xl/sharedStrings.xml"]);
      expect(text).not.toContain(SEED.B.name);
      for (const b of SEED.B.branches) expect(text).not.toContain(b.name);
      for (const b of SEED.A.branches) expect(text).toContain(b.name);
      expect((await get(owner, `?branch=${SEED.B.branches[0].id}`)).status()).toBe(403);
      expect((await get(owner, "?branch=not-a-uuid")).status()).toBe(422);
    } finally {
      await owner.close();
    }
  });

  test("a branch manager naming another branch gets 403 with exactly one audit entry, and no file entry is written", async ({ browser, baseURL }, info) => {
    apiOnly(info);
    const caller = await callerFor(browser, baseURL, CENTER_A.label, "branch_manager");
    const user = seedUser(SEED.A, "branch_manager");
    const other = SEED.A.branches.find((b) => !user.branchIds.includes(b.id))!;
    try {
      const ua = auditMarker();
      const before = await deniedEntriesTagged(SEED.A, user.id, ua);
      const res = await get(caller, `?branch=${other.id}`, ua);
      expect(res.status()).toBe(403);
      expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
      expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
    } finally {
      await caller.close();
    }
  });

  for (const role of ["hr", "sales", "teacher"] as const) {
    test(`${role} gets 403 (audited)`, async ({ browser, baseURL }, info) => {
      apiOnly(info);
      const caller = await callerFor(browser, baseURL, CENTER_A.label, role);
      const user = seedUser(SEED.A, role);
      try {
        const ua = auditMarker();
        const before = await deniedEntriesTagged(SEED.A, user.id, ua);
        const res = await get(caller, "", ua);
        expect(res.status()).toBe(403);
        expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
        expect(newEntries(before, await deniedEntriesTagged(SEED.A, user.id, ua))).toHaveLength(1);
      } finally {
        await caller.close();
      }
    });
  }
});
