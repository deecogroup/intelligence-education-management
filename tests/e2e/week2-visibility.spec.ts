import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { deletePortalFamilyFixture, insertAttendance, insertPortalFamilyFixture, SEED, type PortalFamilyFixture } from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { contentLoaded } from "./loaded";
import { randomTestIp, signIn } from "./sign-in";

// Issue #46 AC5 and AC6 (the parts the page and route suites do not already prove), at the data level:
// - HR and teacher get no price or fee fields, in the page HTML (which carries the server data) or the
//   RSC payload, from the week-2 screens (classes, sessions, roster, students and their enrolments,
//   attendance) and from the import JSON routes (403); a parent's timetable and attendance carry none either.
// - Attendance of a class can be read by neither a user of center B (on B's own subdomain, with A's ids)
//   nor a branch-2 user of center A (the seeded sales user), while the branch manager and owner of the
//   class's branch read it (positive control with the same marker text).
// Week-2 screens are server-rendered pages, so "JSON" here is the page's data (RSC payload); the only
// JSON routes of the slice are /api/import/*. Tenant and branch refusals of every page and route are
// walked by isolation-pages and isolation-routes specs; this file adds the stored-attendance case.
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;
const TN1A = SEED.A.records.schedule.classes.find((c) => c.code === "TN1-A")!;
const TN1A_SESSION = SEED.A.records.schedule.sessions.find((s) => s.classId === TN1A.id)!;
const TN1A_STUDENT = SEED.A.records.schedule.classEnrolments.find((c) => c.classId === TN1A.id)!;
const PAID1 = SEED.A.records.enrolments.find((e) => e.id === SEED.A.records.payments.find((p) => p.branchId === B1)!.enrolmentId)!;

/**
 * A price or fee key with a number (or null or an object) as its value, in JSON or in an escaped RSC string (camelCase or
 * snake_case). The page HTML also carries the whole message bundle, where "price" is a label with a text value: not a field.
 */
const PRICE_KEY = /\\?"(?:[a-zA-Z]*(?:Price|Fee)[a-zA-Z]*|price|fee|(?:list|agreed|unit|total)_?price(?:_vnd)?|fee_vnd|price_vnd|feeVnd|priceVnd)\\?"\s*:\s*(?:-?\d|null|\{)/;
const leaks = (body: string) => PRICE_KEY.test(body);

type Got = { status: number; type: string; text: string };

/**
 * GET as the signed-in user of `center`. The page HTML comes from the request API (Node cannot resolve *.localhost: send the
 * center's Host and the session cookie); the RSC payload from a fetch in the page itself (header RSC: 1), which is how
 * the browser asks and which Next answers without a redirect. The page must already be on the center's origin.
 */
async function get(page: Page, baseURL: string | undefined, center: string, path: string, rsc: boolean): Promise<Got> {
  if (rsc) {
    expect(new URL(page.url()).host, "the page must be on the center's origin").toBe(new URL(centerUrl(baseURL, center)).host);
    return page.evaluate(async (u) => {
      const r = await fetch(u, { headers: { RSC: "1" }, credentials: "include" });
      return { status: r.status, type: r.headers.get("content-type") ?? "", text: await r.text() };
    }, path);
  }
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const res = await page.request.get(new URL(path, baseURL).toString(), { headers: { host: new URL(centerUrl(baseURL, center)).host, cookie }, maxRedirects: 0 });
  return { status: res.status(), type: res.headers()["content-type"] ?? "", text: await res.text() };
}

test("the price scanner itself finds keys and amounts (so a clean result means something)", () => {
  expect(leaks('{"listPrice":4500000}')).toBe(true);
  expect(leaks('\\"agreedPriceVnd\\":1')).toBe(true);
  expect(leaks('{"fee_vnd":1}')).toBe(true);
  expect(leaks('{"feeVnd":4500000}')).toBe(true);
  expect(leaks('\\"priceVnd\\":null')).toBe(true);
  expect(leaks('{"price_vnd":{"a":1}}')).toBe(true);
  expect(leaks('{"price":null}')).toBe(true);
  expect(leaks('{"className":"TN1-A","feedback":"ok","price":"Học phí"}')).toBe(false);
});

const WEEK2_PAGES = [
  "/staff/courses",
  "/staff/classes",
  `/staff/classes/${TN1A.id}`,
  `/staff/classes/${TN1A.id}?tab=roster`,
  `/staff/classes/${TN1A.id}/sessions/${TN1A_SESSION.id}`,
  "/staff/students",
  `/staff/students/${TN1A_STUDENT.studentId}`,
  `/staff/students/${PAID1.studentId}`,
  `/staff/students/${PAID1.studentId}/enrolments/${PAID1.id}`,
  "/staff/students/import",
  "/teacher",
  `/teacher/sessions/${TN1A_SESSION.id}`,
  `/teacher/sessions/${TN1A_SESSION.id}/attendance`,
];

test("owner control: the enrolment page of a paid student does carry prices", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const res = await get(page, baseURL, CENTER_A.label, `/staff/students/${PAID1.studentId}/enrolments/${PAID1.id}`, true);
  expect(res.status).toBe(200);
  expect(res.type).toContain("text/x-component");
  expect(leaks(res.text)).toBe(true);
  // ...and shows it.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${PAID1.studentId}/enrolments/${PAID1.id}`));
  await contentLoaded(page);
  await expect(page.locator("main")).toContainText("₫");
});

test("owner control: the courses page carries the fee key", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  for (const rsc of [false, true]) {
    const res = await get(page, baseURL, CENTER_A.label, "/staff/courses", rsc);
    expect(res.status).toBe(200);
    expect(leaks(res.text), `owner /staff/courses rsc=${rsc}`).toBe(true);
  }
});

for (const role of ["hr", "teacher"]) {
  test(`${role}: no price, fee or amount in any week-2 page or its RSC payload`, async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await signIn(page, baseURL, CENTER_A.label, role);
    const opened: string[] = [];
    for (const path of WEEK2_PAGES) {
      for (const rsc of [false, true]) {
        const res = await get(page, baseURL, CENTER_A.label, path, rsc);
        expect(res.status, `${role} ${path} rsc=${rsc}`).toBeLessThan(500);
        if (rsc) expect(res.type, `${role} ${path} is an RSC payload`).toContain("text/x-component");
        expect(leaks(res.text), `${role} ${path} rsc=${rsc} has a price key`).toBe(false);
        if (res.status === 200 && !rsc) opened.push(path);
      }
    }
    // What is shown: no amount in the page content either.
    // A not-found page streams with status 200 and its text sits in every page's message bundle,
    // so "really opened" is judged on the visible main content, not on the HTML.
    const read: string[] = [];
    for (const path of opened) {
      await page.goto(centerUrl(baseURL, CENTER_A.label, path));
      await contentLoaded(page);
      const main = page.locator("main");
      await expect(main, `${role} ${path} shows an amount`).not.toContainText("₫");
      if (!(await main.innerText()).includes("Không tìm thấy trang")) read.push(path);
    }
    // The scan means something only if the role really opened week-2 screens.
    expect(read, `${role} opened`).toContain(`/staff/classes/${TN1A.id}`);
  });

  test(`${role}: the import JSON routes refuse with only an error code`, async ({ page, baseURL }) => {
    const owner = await page.context().newPage();
    await signIn(owner, baseURL, CENTER_A.label, "owner");
    const origin = new URL(centerUrl(baseURL, CENTER_A.label)).origin;
    const jobId = await owner.evaluate(async (branch) => {
      const form = new FormData();
      form.set("branchId", branch);
      form.set("kind", "enrolments");
      form.set("file", new File(["Mã HV,Khóa học,Học phí\nHV000001,Khóa Mẫu,4500000\n"], "a.csv", { type: "text/csv" }));
      return ((await (await fetch("/api/import/files", { method: "POST", body: form })).json()) as { jobId: string }).jobId;
    }, B1);
    expect(jobId).toMatch(/^[0-9a-f-]{36}$/);
    await owner.close();
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    const headers = { host: new URL(origin).host, cookie, origin };
    for (const route of [`/api/import/jobs/${jobId}/rows?filter=all`, `/api/import/jobs/${jobId}/result`]) {
      const res = await page.request.get(new URL(route, baseURL).toString(), { headers, maxRedirects: 0 });
      // HR imports teacher files (#177): the database hides the enrolment job from it, so it answers 404.
      expect(res.status(), route).toBe(role === "hr" ? 404 : 403);
      expect(await res.json()).toEqual({ error: { code: role === "hr" ? "not_found" : "auth.forbidden" } });
    }
  });
}

let fixture: PortalFamilyFixture | undefined;
test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
});

async function makeFixture() {
  const tag = `W2V${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  const f = (fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  }));
  const note = `Ghi chú điểm danh ${tag} (mẫu)`;
  await insertAttendance(SEED.A, f.sessions[0].id, [{ studentId: f.children[0].id, status: "absent", note }]);
  return { f, note };
}

test("attendance of a class is read by its branch, not by center B or a branch-2 user (ids guessed)", async ({ page, baseURL }) => {
  const { f, note } = await makeFixture();
  const paths = [`/staff/classes/${f.classId}/sessions/${f.sessions[0].id}`, `/staff/classes/${f.classId}?tab=roster`];
  const sees = async (center: string, role: string, path: string) => {
    await page.context().clearCookies();
    await signIn(page, baseURL, center, role);
    const out: Got[] = [];
    for (const rsc of [false, true]) out.push(await get(page, baseURL, center, path, rsc));
    return out;
  };

  // Positive control: the branch manager of the class's branch reads the child's mark (the note shows on the session page).
  for (const r of await sees(CENTER_A.label, "branch_manager", paths[0])) {
    expect(r.status).toBe(200);
    expect(r.text).toContain(f.children[0].fullName);
    expect(r.text).toContain(note);
  }
  // Center B (own subdomain, valid B session) and the branch-2 sales user of A: nothing, no names, no note.
  for (const [center, role] of [
    [CENTER_B.label, "owner"],
    [CENTER_B.label, "branch_manager"],
    [CENTER_A.label, "sales"],
  ] as const) {
    for (const path of paths) {
      for (const r of await sees(center, role, path)) {
        const label = `${center} ${role} ${path}`;
        // The not-found page (no hint the record exists); it streams, so its status can still be 200.
        expect(r.text, label).toContain("Không tìm thấy trang");
        expect(r.text, label).not.toContain(note);
        expect(r.text, label).not.toContain(f.children[0].fullName);
        expect(r.text, label).not.toContain(f.classmate.fullName);
      }
    }
  }
});

test("a parent's timetable and attendance carry no price, fee or amount", async ({ page, baseURL }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const { f, note } = await makeFixture();
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  for (const path of [`/portal/schedule?child=${f.children[0].id}`, "/portal/attendance"]) {
    for (const rsc of [false, true]) {
      const res = await get(page, baseURL, CENTER_A.label, path, rsc);
      const body = res.text;
      expect(res.status, `${path} rsc=${rsc}`).toBe(200);
      if (path.startsWith("/portal/schedule")) expect(body).toContain(f.className);
      expect(leaks(body), `${path} rsc=${rsc}`).toBe(false);
      // The staff note on the mark is never sent to families.
      expect(body).not.toContain(note);
    }
  }
});
