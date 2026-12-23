import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIResponse, type Page } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  deletePortalPaymentsFixture,
  insertPortalLessonFixture,
  insertPortalFamilyFixture,
  insertPortalPaymentsFixture,
  SEED,
  type PortalFamilyFixture,
  type PortalPaymentsFixture,
} from "./db";
import {
  grantPortalConsentIfAsked,
  PORTAL_COOKIE,
  portalSignIn,
  unknownFakePhone,
} from "./portal";
import { randomTestIp } from "./sign-in";
import { contentLoaded } from "./loaded";

// Portal isolation matrix (issue #366, from the #174 review): a parent signed in to center A asks every
// /portal/** page for another family's child, an adult student account of another family, a classmate and another
// center's child (`?child=<id>`) and always gets the 404 page, with nothing of that child on it. Pages are
// discovered from src/app/portal, as isolation-pages.spec.ts does for staff: a new portal page or route fails the
// discovery test until it is added to CHILD_PAGES (the matrix), DYNAMIC (filled with ids) or NOT_CHILD_SCOPED
// (with the reason). Each portal page's own spec keeps its feature checks; this one is the shared safety net.

const APP_DIR = path.join(__dirname, "..", "..", "src", "app", "portal");
const NOT_FOUND = "Không tìm thấy trang";
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;

/** Pages that take `?child=`: the matrix opens each with every foreign child id. */
const CHILD_PAGES = new Set([
  "/portal",
  "/portal/schedule",
  "/portal/learning",
  "/portal/learning/results",
  "/portal/learning/syllabus",
  "/portal/attendance",
  "/portal/absence",
  "/portal/payments",
]);
/** Reads no child data but passes a `?child=` on to its links; each link is followed with a foreign id (and 404s). */
const PASSES_CHILD_ON = new Set(["/portal/more"]);
/** Pages with a dynamic segment: the matrix fills the ids below and also adds `?child=`. */
const DYNAMIC = new Set([
  "/portal/learning/[sessionId]",
  "/portal/payments/receipts/[receiptId]/pdf",
]);
/** Pages and routes that show no child's data, with the reason. */
const NOT_CHILD_SCOPED: Record<string, string> = {
  "/portal/sign-in": "public sign-in, no session and no child data",
  "/portal/consent":
    "lists only the signed-in account's own children and ignores ?child=",
  "/portal/settings/consent":
    "lists only the signed-in account's own children and ignores ?child=",
  "/portal/[section]":
    "static pages above win for every section; the rest is a placeholder without data",
};

type Found = { pages: string[]; routes: string[] };
function discover(dir: string, segments: string[], out: Found): Found {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue;
      discover(
        path.join(dir, entry.name),
        /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name],
        out,
      );
    } else if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name))
      out.pages.push(`/${segments.join("/")}`);
    else if (/^route\.(tsx|ts|jsx|js)$/.test(entry.name))
      out.routes.push(
        `/${segments.join("/")}/${entry.name.replace(/\.\w+$/, "")}`,
      );
  }
  return out;
}
const FOUND = discover(APP_DIR, ["portal"], { pages: [], routes: [] });
// Route handlers show up as their own pattern; only the receipt PDF exists today.
const ROUTES = FOUND.routes.map((r) => r.replace(/\/route$/, ""));

const url = (baseURL: string | undefined, p: string) =>
  centerUrl(baseURL, CENTER_A.label, p);

test("discovery: every portal page and route is in the matrix or explained", ({}, info) => {
  test.skip(info.project.name !== "desktop", "runs once (desktop project)");
  expect(FOUND.pages.length).toBeGreaterThan(8);
  for (const p of [...FOUND.pages, ...ROUTES]) {
    expect(
      CHILD_PAGES.has(p) ||
        PASSES_CHILD_ON.has(p) ||
        DYNAMIC.has(p) ||
        Object.hasOwn(NOT_CHILD_SCOPED, p),
      `${p}: add it to CHILD_PAGES, PASSES_CHILD_ON, DYNAMIC or NOT_CHILD_SCOPED in portal-isolation.spec.ts`,
    ).toBe(true);
  }
  const all = new Set([...FOUND.pages, ...ROUTES]);
  for (const p of [
    ...CHILD_PAGES,
    ...PASSES_CHILD_ON,
    ...DYNAMIC,
    ...Object.keys(NOT_CHILD_SCOPED),
  ])
    expect(all.has(p), `${p}: stale entry`).toBe(true);
});

test.describe("matrix", () => {
  let fixture: PortalFamilyFixture | undefined;
  let money: PortalPaymentsFixture | undefined;

  test.beforeEach(async ({ page }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
    const tag = `ISO${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
    fixture = await insertPortalFamilyFixture(SEED.A, {
      tag,
      branchId: B1,
      courseId: COURSE.id,
      teacherDisplayName: `Cô Mai ${tag}`,
      phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
    });
    money = await insertPortalPaymentsFixture(SEED.A, fixture);
  });

  test.afterEach(async () => {
    await deletePortalPaymentsFixture(SEED.A, fixture);
    await deletePortalFamilyFixture(SEED.A, fixture);
    fixture = undefined;
    money = undefined;
  });

  /** GET with the signed-in session: Node cannot resolve *.localhost, so go to the server with the center's Host header. */
  async function api(
    page: Page,
    baseURL: string | undefined,
    p: string,
  ): Promise<APIResponse> {
    const cookie = (await page.context().cookies())
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    return page.request.get(new URL(p, baseURL).toString(), {
      headers: {
        host: new URL(centerUrl(baseURL, CENTER_A.label)).host,
        cookie,
      },
      maxRedirects: 0,
    });
  }

  /** The parent of the only child who is in no class: every id below belongs to someone else. */
  async function signInAsOutsider(page: Page, baseURL: string | undefined) {
    await portalSignIn(
      page,
      baseURL,
      CENTER_A.label,
      fixture!.emptyGuardianPhone,
    );
    await grantPortalConsentIfAsked(page);
  }

  function foreignChildIds(f: PortalFamilyFixture) {
    return {
      "another family's child": f.children[0].id,
      "a classmate of another family": f.classmate.id,
      "another family's adult student account": f.adult.id,
      "another center's child": SEED.B.records.students[0].id,
      "a malformed id": "khong-phai-ma",
    };
  }

  test("every portal page answers 404 for another family's and another center's child", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const f = fixture!;
    await signInAsOutsider(page, baseURL);
    for (const [who, id] of Object.entries(foreignChildIds(f))) {
      for (const p of CHILD_PAGES) {
        await page.goto(url(baseURL, `${p}?child=${id}`));
        await expect(
          page.getByRole("heading", { level: 1, name: NOT_FOUND }),
          `${p} with ${who}`,
        ).toBeVisible();
        for (const name of [
          f.children[0].fullName,
          f.classmate.fullName,
          f.adult.fullName,
        ])
          await expect(page.locator("body")).not.toContainText(name);
      }
    }
    // Control: the signed-in parent's own child opens every page (the 404s above are not a broken page).
    for (const p of CHILD_PAGES) {
      await page.goto(url(baseURL, `${p}?child=${f.emptyChild.id}`));
      // Positive wait first: an h1 that is not the 404 title, so "no 404" below is not a pass on an empty shell.
      await expect(
        page
          .locator("main")
          .getByRole("heading", { level: 1 })
          .filter({ hasNotText: NOT_FOUND })
          .first(),
        `${p} with the own child`,
      ).toBeVisible();
      await contentLoaded(page);
      await expect(
        page.getByRole("heading", { level: 1, name: NOT_FOUND }),
        `${p} with the own child`,
      ).toHaveCount(0);
      await expect(
        page.locator("main").getByRole("heading", { level: 1 }).first(),
        p,
      ).toBeVisible();
    }
  });

  test("the More page shows no foreign child and every link it passes the id to is a 404", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const f = fixture!;
    await signInAsOutsider(page, baseURL);
    for (const [who, id] of Object.entries(foreignChildIds(f))) {
      await page.goto(url(baseURL, `/portal/more?child=${id}`));
      await expect(page.getByTestId("portal-more-title"), who).toBeVisible();
      for (const name of [
        f.children[0].fullName,
        f.classmate.fullName,
        f.adult.fullName,
      ])
        await expect(page.locator("body")).not.toContainText(name);
      const hrefs = await page
        .locator('main [data-testid^="more-"]')
        .evaluateAll((els) =>
          els
            .map((e) => e.getAttribute("href"))
            .filter((h): h is string => !!h && h.startsWith("/portal/")),
        );
      expect(hrefs.length, `${who}: the links of More`).toBeGreaterThan(2);
      for (const href of hrefs) {
        await page.goto(
          url(baseURL, href.includes("child=") ? href : `${href}?child=${id}`),
        );
        // Pages in NOT_CHILD_SCOPED ignore ?child= and list only the account's own children: they never 404, so only assert that no foreign child shows.
        if (Object.hasOwn(NOT_CHILD_SCOPED, href.split("?")[0])) {
          await contentLoaded(page);
          for (const name of [
            f.children[0].fullName,
            f.classmate.fullName,
            f.adult.fullName,
          ])
            await expect(
              page.locator("body"),
              `${href} (${who})`,
            ).not.toContainText(name);
          continue;
        }
        // A malformed id is dropped by More (links carry none): then the page is the parent's own, so only assert the 404 when the link carries the id.
        if (href.includes("child="))
          await expect(
            page.getByRole("heading", { level: 1, name: NOT_FOUND }),
            `${href} (${who})`,
          ).toBeVisible();
        else if (id === "khong-phai-ma")
          await expect(
            page.getByRole("heading", { level: 1, name: NOT_FOUND }),
            `${href} (${who})`,
          ).toBeVisible();
      }
    }
  });

  test("a lesson of another family's class is a 404, with any child id", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const f = fixture!;
    await signInAsOutsider(page, baseURL);
    const lessons = [
      f.sessions[0].id,
      SEED.B.records.schedule.sessions[0].id,
      "khong-phai-ma",
      "00000000-0000-4000-8000-000000000000",
    ];
    for (const sessionId of lessons) {
      // No ?child= (the parent's only child, who is in no class), their own child, and each foreign id.
      for (const query of [
        "",
        `?child=${f.emptyChild.id}`,
        ...Object.values(foreignChildIds(f)).map((id) => `?child=${id}`),
      ]) {
        await page.goto(url(baseURL, `/portal/learning/${sessionId}${query}`));
        await expect(
          page.getByRole("heading", { level: 1, name: NOT_FOUND }),
          `/portal/learning/${sessionId}${query}`,
        ).toBeVisible();
        await expect(page.locator("body")).not.toContainText(f.className);
      }
    }
  });

  test("a classmate's or an adult student's id is a 404 for a parent whose own child shares their class", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const f = fixture!;
    await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
    await grantPortalConsentIfAsked(page);
    // A taught lesson of the parent's own class (the future sessions of the fixture have no lesson page).
    const lesson = await insertPortalLessonFixture(SEED.A, f, {
      courseId: COURSE.id,
      lessonNo: 1,
      absentId: f.children[0].id,
      tag: `ISO${Date.now() % 1_000_000}`,
    });
    const names = [f.classmate.fullName, f.adult.fullName];
    const notFound = page.getByRole("heading", { level: 1, name: NOT_FOUND });
    for (const [who, id] of [
      ["a classmate", f.classmate.id],
      ["an adult student of the same class", f.adult.id],
    ]) {
      for (const p of CHILD_PAGES) {
        await page.goto(url(baseURL, `${p}?child=${id}`));
        await expect(notFound, `${p} with ${who}`).toBeVisible();
        for (const name of names)
          await expect(page.locator("body")).not.toContainText(name);
      }
      // The lesson of the parent's own class: the class is shared, the child is not.
      await page.goto(
        url(baseURL, `/portal/learning/${lesson.sessionId}?child=${id}`),
      );
      await expect(notFound, `lesson with ${who}`).toBeVisible();
      for (const name of names)
        await expect(page.locator("body")).not.toContainText(name);
    }
    // Controls: the parent's own child opens every page and the lesson (the 404s above are not broken pages).
    for (const p of CHILD_PAGES) {
      await page.goto(url(baseURL, `${p}?child=${f.children[0].id}`));
      await contentLoaded(page);
      await expect(notFound, `${p} with the own child`).toHaveCount(0);
      await expect(
        page.locator("main").getByRole("heading", { level: 1 }).first(),
        p,
      ).toBeVisible();
    }
    await page.goto(
      url(
        baseURL,
        `/portal/learning/${lesson.sessionId}?child=${f.children[0].id}`,
      ),
    );
    await contentLoaded(page);
    await expect(notFound).toHaveCount(0);
    await expect(page.getByTestId("portal-lesson-detail")).toBeVisible();
  });

  test("an adult student account cannot open a parent's child or a classmate", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const f = fixture!;
    await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
    await grantPortalConsentIfAsked(page);
    const notFound = page.getByRole("heading", { level: 1, name: NOT_FOUND });
    for (const id of [f.children[0].id, f.classmate.id]) {
      for (const p of CHILD_PAGES) {
        await page.goto(url(baseURL, `${p}?child=${id}`));
        await expect(notFound, `${p} ${id}`).toBeVisible();
        for (const name of [f.children[0].fullName, f.classmate.fullName])
          await expect(page.locator("body")).not.toContainText(name);
      }
    }
  });

  test("another family's receipt PDF is a 404 and never cached", async ({
    page,
    baseURL,
  }) => {
    const f = fixture!;
    const m = money!;
    await signInAsOutsider(page, baseURL);
    const ids = [
      m.overdue.receiptId,
      m.paid.receiptId,
      m.overdue.voidedReceiptId,
      "khong-phai-ma",
      "00000000-0000-4000-8000-000000000000",
    ];
    for (const id of ids) {
      // The child never comes from the query string, so a foreign ?child= cannot unlock it either.
      for (const query of [
        "",
        `?child=${m.overdue.studentId}`,
        `?child=${f.classmate.id}`,
      ]) {
        const res = await api(
          page,
          baseURL,
          `/portal/payments/receipts/${id}/pdf${query}`,
        );
        expect(res.status(), `${id}${query}`).toBe(404);
        expect(res.headers()["cache-control"]).toBe("private, no-store");
        expect(res.headers()["content-type"]).not.toBe("application/pdf");
      }
    }
  });

  test("a portal session of center A opens no portal page on center B's subdomain", async ({
    page,
    baseURL,
    context,
  }) => {
    test.setTimeout(120_000);
    await signInAsOutsider(page, baseURL);
    const session = (await context.cookies()).find(
      (c) => c.name === PORTAL_COOKIE,
    )!;
    expect(session).toBeDefined();
    await context.addCookies([
      {
        ...session,
        domain: new URL(centerUrl(baseURL, CENTER_B.label)).hostname,
      },
    ]);
    const ids = [fixture!.emptyChild.id, SEED.B.records.students[0].id];
    for (const p of [...CHILD_PAGES, ...PASSES_CHILD_ON, ...DYNAMIC]) {
      const concrete = p
        .replace("[sessionId]", fixture!.sessions[0].id)
        .replace("[receiptId]", money!.paid.receiptId);
      for (const id of ids) {
        await page.goto(
          centerUrl(baseURL, CENTER_B.label, `${concrete}?child=${id}`),
        );
        await expect(page, p).toHaveURL(new RegExp("/portal/sign-in"));
        await contentLoaded(page);
        await expect(page.getByText(CENTER_A.name)).toHaveCount(0);
      }
    }
  });
});
