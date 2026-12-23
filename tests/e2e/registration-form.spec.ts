import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { uniqueFakePhone } from "./fake-phone";
import {
  addGuardiansTo,
  auditEntriesTagged,
  auditMarker,
  changeAgreedPrice,
  clearSettings,
  deleteScheduleFixture,
  deniedEntriesTagged,
  insertScheduleFixture,
  insertUnpricedEnrolment,
  newEntries,
  removeGuardiansOf,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Registration form (issue #88) on the seeded fake center A, at 375 px and 1280 px.
// - AC1: the form shows student, parents, course, start date, sessions or months, list and agreed
//   price with the discount line, the payment schedule and the policy text.
// - AC2: without a center text a placeholder is printed and marked "Nội dung mẫu" on screen only.
// - AC3: the owner edits the policy text on the Center rules screen; the next form shows it.
// - AC4: one registration_form.printed audit entry per open, none for a prefetch or a blocked form.
// - AC5: HR and teachers get 403 (audited permission.denied); other branch, tenant and bad ids are 404.
// The policy text is one setting shared by both projects, so everything that reads or writes it
// runs on the desktop project only; the phone project checks layout. Fake data only ("Mẫu").
const A = SEED.A;
const [B1, B2] = A.branches;
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const FORBIDDEN = "Bạn không có quyền xem trang này";
const NOT_FOUND = "Không tìm thấy trang";
const POLICY_KEY = "registration_form.policy_text";
const AUDIT = "registration_form.printed";
const DISCOUNT = 500_000;

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const fixtures: ScheduleFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) {
    await removeGuardiansOf(A, f.studentId);
    await deleteScheduleFixture(A, f);
  }
  await clearSettings(A, [POLICY_KEY]);
});

type Made = { f: ScheduleFixture; name: string; course: ReturnType<typeof courseAt>; price: number; tag: string };

/** A fake student with two guardians and an enrolment priced DISCOUNT below the course fee. */
async function make(
  info: TestInfo,
  label: string,
  o: { branchId?: string; schedule?: "none" | "three"; unpriced?: boolean } = {},
): Promise<Made> {
  const branchId = o.branchId ?? B1.id;
  const course = courseAt(branchId);
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Phiếu Ghi Danh ${tag} (mẫu)`;
  const price = course.feeVnd - DISCOUNT;
  const base = { code: `E2E-RF-${tag}`.slice(0, 40), fullName: name, branchId, courseId: course.id, startDate: "2027-01-04" };
  const f = o.unpriced
    ? await insertUnpricedEnrolment(A, base)
    : await insertScheduleFixture(A, {
        ...base,
        priceVnd: price,
        instalments:
          o.schedule === "three"
            ? [
                { dueDate: "2027-01-04", amountVnd: 500_000 },
                { dueDate: "2027-02-04", amountVnd: 500_000 },
                { dueDate: "2027-03-04", amountVnd: price - 1_000_000 },
              ]
            : undefined,
      });
  fixtures.push(f);
  await addGuardiansTo(A, f.studentId, [
    { fullName: `Phụ Huynh Mẫu ${tag}`, phone: uniqueFakePhone(), relationship: "mother", isPrimary: true },
    { fullName: `Phụ Huynh Mẫu Hai ${tag}`, phone: uniqueFakePhone(), relationship: "father", isPrimary: false },
  ]);
  return { f, name, course, price, tag };
}

const enrolmentUrl = (baseURL: string | undefined, f: ScheduleFixture) =>
  centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);
const formUrl = (baseURL: string | undefined, f: ScheduleFixture, label: string = CENTER_A.label) =>
  centerUrl(baseURL, label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}/registration-form`);

/** A context whose requests carry a unique user agent (the audit stores it), signed in as `role`. */
async function asRole(browser: Browser, baseURL: string | undefined, role: string, label: string = CENTER_A.label) {
  const ua = auditMarker();
  const context = await browser.newContext({ userAgent: ua });
  const page = await context.newPage();
  await signIn(page, baseURL, label, role);
  return { page, ua, context };
}

async function expectFilledForm(page: Page, m: Made) {
  const mm = m.course.billingUnit === "months";
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Phiếu ghi danh của ${m.name}`);
  await expect(page.getByTestId("registration-form-title")).toHaveText("Phiếu ghi danh");
  await expect(page.getByTestId("registration-form-student")).toHaveText(m.name);
  // Guardians with the phone as 4-3-3.
  const guardians = page.getByTestId("registration-form-guardians").getByRole("listitem");
  await expect(guardians).toHaveCount(2);
  await expect(guardians.nth(0)).toContainText(/^Mẹ: Phụ Huynh Mẫu .* · 0100 \d{3} \d{3} \(Liên hệ chính\)$/);
  await expect(guardians.nth(1)).toContainText(/^Bố: Phụ Huynh Mẫu Hai .* · 0100 \d{3} \d{3}$/);
  await expect(page.getByTestId("registration-form-guardians")).not.toContainText(/0100\d{6}/);
  // Course, start date, quantity.
  await expect(page.getByTestId("registration-form-course")).toContainText(m.course.name);
  await expect(page.getByTestId("registration-form-startDate")).toContainText("04/01/2027");
  const qty = page.getByTestId("registration-form-quantity");
  await expect(qty).toContainText(mm ? "Số tháng" : "Số buổi");
  await expect(qty).toContainText(mm ? `${m.course.monthCount} tháng` : `${m.course.sessionCount} buổi`);
  // List price, discount, agreed price.
  await expect(page.getByTestId("registration-form-listPrice")).toContainText(vnd(m.course.feeVnd));
  await expect(page.getByTestId("registration-form-discount")).toContainText(`-${vnd(DISCOUNT)}`);
  await expect(page.getByTestId("registration-form-agreedPrice")).toContainText(vnd(m.price));
  await expect(page.getByTestId("registration-form-signatures")).toBeVisible();
}

async function expectThreeInstalments(page: Page, m: Made) {
  await expect(page.getByTestId("registration-form-schedule-default")).toHaveCount(0);
  const rows = page.getByTestId("registration-form-schedule").locator("tbody tr");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Đợt 1/3");
  await expect(rows.nth(0)).toContainText("04/01/2027");
  await expect(rows.nth(0)).toContainText(vnd(500_000));
  await expect(rows.nth(1)).toContainText("Đợt 2/3");
  await expect(rows.nth(1)).toContainText("04/02/2027");
  await expect(rows.nth(2)).toContainText("Đợt 3/3");
  await expect(rows.nth(2)).toContainText("04/03/2027");
  await expect(rows.nth(2)).toContainText(vnd(m.price - 1_000_000));
}

test("AC1, AC2, AC4: owner, branch manager, accountant and sales open the form from the enrolment page; one audit entry per open, none for hover", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "role and placeholder checks run once (desktop project)");
  const own = await make(info, "O", { schedule: "three" });
  const salesOwn = await make(info, "S", { branchId: B2.id, schedule: "three" });
  const cases: [string, Made][] = [
    ["owner", own],
    ["branch_manager", own],
    ["accountant", own],
    ["sales", salesOwn],
  ];
  for (const [role, m] of cases) {
    const { page, ua, context } = await asRole(browser, baseURL, role);
    try {
      const since = new Date(Date.now() - 2000);
      const mine = async () => (await auditEntriesTagged(A, AUDIT, ua, since)).filter((e) => e.entity_id === m.f.enrolmentId);
      await page.goto(enrolmentUrl(baseURL, m.f));
      const link = page.getByTestId("registration-form-link");
      await expect(link).toHaveText("In phiếu ghi danh");
      await expect(link).toHaveAttribute("href", `/staff/students/${m.f.studentId}/enrolments/${m.f.enrolmentId}/registration-form`);
      // Rendering and hovering the link is not a print.
      await link.hover();
      await page.waitForTimeout(1200);
      expect(await mine(), `${role}: hover/prefetch wrote an entry`).toHaveLength(0);

      await link.click();
      await expect(page).toHaveURL(formUrl(baseURL, m.f));
      await expectFilledForm(page, m);
      await expectThreeInstalments(page, m);
      // AC2: placeholder text and its mark.
      await expect(page.getByTestId("registration-form-placeholder-mark")).toHaveText("Nội dung mẫu");
      await expect(page.getByTestId("registration-form-policy")).toContainText("Quy định của trung tâm về học phí, hoàn phí");
      const entries = await mine();
      expect(entries, `${role}: one entry for one open`).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        entity_type: "enrolment",
        branch_id: m === own ? B1.id : B2.id,
        data: { studentId: m.f.studentId, priceRevision: 1, instalmentCount: 3, scheduleDefault: false, policyPlaceholder: true },
      });
      // A second open is a second print.
      await page.reload();
      await expect(page.getByTestId("registration-form-paper")).toBeVisible();
      expect(await mine()).toHaveLength(2);
      if (role === "owner") await shot(page, info, "registration-form");
    } finally {
      await context.close();
    }
  }
});

test("AC1: sessions or months, list price, discount line and instalments fit at 375 px and 1280 px without overflow", async ({ page, baseURL }, info) => {
  const m = await make(info, "L", { schedule: "three" });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(formUrl(baseURL, m.f));
  await expectFilledForm(page, m);
  await expectThreeInstalments(page, m);
  await expect(page.getByTestId("registration-form-print")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "registration-form-layout");
});

test("AC1: the print button calls window.print once; print media hides controls, the placeholder mark and the app chrome and asks for A4", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "placeholder state is shared with the policy test (desktop project)");
  const m = await make(info, "R", { schedule: "three" });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(formUrl(baseURL, m.f));
  await expect(page.getByTestId("registration-form-placeholder-mark")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => void ((window as unknown as { __prints: number }).__prints += 1);
  });
  await page.getByTestId("registration-form-print").click();
  expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);

  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("registration-form-paper")).toBeVisible();
  await expect(page.getByTestId("registration-form-print")).toBeHidden();
  await expect(page.getByTestId("registration-form-placeholder-mark")).toBeHidden();
  await expect(page.getByText("Trung tâm chưa nhập quy định.")).toBeHidden();
  await expect(page.getByRole("link", { name: "Quay lại lịch đóng học phí" })).toBeHidden();
  await expect(page.locator("header").first()).toBeHidden();
  await expect(page.getByTestId("staff-sidebar")).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toBeHidden();
  // The policy (placeholder) text itself still prints, and the signature block.
  await expect(page.getByTestId("registration-form-policy")).toBeVisible();
  await expect(page.getByTestId("registration-form-signatures")).toBeVisible();
  const css = await page.evaluate(() =>
    [...document.styleSheets].flatMap((s) => [...s.cssRules]).map((r) => r.cssText).concat([...document.querySelectorAll("style")].map((s) => s.textContent ?? "")).join("\n"),
  );
  expect(css).toMatch(/@page\s*\{[^}]*size:\s*A4/);
  await shot(page, info, "registration-form-print");
  await page.emulateMedia({ media: "screen" });
});

test("AC3: the owner edits the policy text; the next form shows it without the placeholder mark; managers read it, sales cannot edit", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "the policy text is shared by both projects (desktop project only)");
  const m = await make(info, "P", { schedule: "three" });
  const text = `Quy định mẫu ${m.tag}: học phí đóng theo từng đợt.\nDòng thứ hai của đoạn.\n\n- Bảo lưu tối đa 30 ngày (mẫu)\n- Học bù trong 14 ngày (mẫu)`;
  const owner = await asRole(browser, baseURL, "owner");
  try {
    const rulesUrl = centerUrl(baseURL, CENTER_A.label, "/staff/settings/rules");
    await owner.page.goto(rulesUrl);
    const row = owner.page.locator(`[data-rule="${POLICY_KEY}"]`);
    const area = row.getByLabel("Quy định in trên phiếu ghi danh", { exact: true });
    await area.fill(text);
    await expect(row.getByTestId("policy-text-count")).toContainText(`${[...text].length}/4000 ký tự`);
    await row.locator("xpath=ancestor::form").getByRole("button", { name: "Lưu" }).click();
    await expect(row.locator("xpath=ancestor::form").getByRole("status")).toHaveText("Đã lưu quy định.");
    await expect(row.getByText("Đã thay đổi")).toBeVisible();

    // The next form shows it (paragraph with a line break, then a list) and no placeholder.
    const since = new Date(Date.now() - 2000);
    await owner.page.goto(formUrl(baseURL, m.f));
    const policy = owner.page.getByTestId("registration-form-policy");
    await expect(policy).toContainText(`Quy định mẫu ${m.tag}: học phí đóng theo từng đợt.`);
    await expect(policy).toContainText("Dòng thứ hai của đoạn.");
    await expect(policy.getByRole("listitem")).toHaveText(["Bảo lưu tối đa 30 ngày (mẫu)", "Học bù trong 14 ngày (mẫu)"]);
    await expect(policy).not.toContainText("Quy định của trung tâm về học phí, hoàn phí");
    await expect(owner.page.getByTestId("registration-form-placeholder-mark")).toHaveCount(0);
    await expect(owner.page.getByText("Nội dung mẫu")).toHaveCount(0);
    const entries = (await auditEntriesTagged(A, AUDIT, owner.ua, since)).filter((e) => e.entity_id === m.f.enrolmentId);
    expect(entries).toHaveLength(1);
    expect(entries[0].data).toMatchObject({ policyPlaceholder: false });
    await shot(owner.page, info, "registration-form-policy");

    // Tags and markup in the text are printed as text, never as HTML.
    await owner.page.goto(rulesUrl);
    await area.fill(`<b>đậm</b> <script>window.__x=1</script> mẫu ${m.tag}`);
    await row.locator("xpath=ancestor::form").getByRole("button", { name: "Lưu" }).click();
    // Wait for the save itself: the "changed" badge is already there from the first save.
    await expect(row.locator("xpath=ancestor::form").getByRole("status")).toHaveText("Đã lưu quy định.");
    await expect(row.getByText("Đã thay đổi")).toBeVisible();
    await owner.page.goto(formUrl(baseURL, m.f));
    await expect(owner.page.getByTestId("registration-form-policy")).toContainText(`<b>đậm</b> <script>window.__x=1</script> mẫu ${m.tag}`);
    expect(await owner.page.evaluate(() => (window as unknown as { __x?: number }).__x)).toBeUndefined();
    expect(await owner.page.locator("[data-testid=registration-form-policy] b").count()).toBe(0);

    // Over the limit is refused next to the field.
    await owner.page.goto(rulesUrl);
    await expect(row.getByText("Đã thay đổi")).toBeVisible();
    // No client-side truncation: the counter warns and the server refuses on save.
    await area.fill("a".repeat(4001));
    await expect(row.getByTestId("policy-text-count")).toHaveAttribute("data-over", "true");
    await row.locator("xpath=ancestor::form").getByRole("button", { name: "Lưu" }).click();
    await expect(row.getByRole("alert").or(row.locator("[aria-invalid=true]")).first()).toBeVisible();

    // Branch manager: read-only (value as text, no textarea, no save).
    const bm = await asRole(browser, baseURL, "branch_manager");
    try {
      await bm.page.goto(rulesUrl);
      const bmRow = bm.page.locator(`[data-rule="${POLICY_KEY}"]`);
      await expect(bmRow.getByTestId("rule-value")).toContainText(`mẫu ${m.tag}`);
      await expect(bm.page.locator("main textarea")).toHaveCount(0);
      await expect(bm.page.getByRole("button", { name: "Lưu" })).toHaveCount(0);
    } finally {
      await bm.context.close();
    }
    // Sales: refused.
    const sales = await asRole(browser, baseURL, "sales");
    try {
      await sales.page.goto(rulesUrl);
      await expect(sales.page.getByText(FORBIDDEN)).toBeVisible();
      await expect(sales.page.locator("main textarea")).toHaveCount(0);
      await expect(sales.page.getByText(`mẫu ${m.tag}`)).toHaveCount(0);
    } finally {
      await sales.context.close();
    }

    // Back to the default: the placeholder returns.
    await owner.page.goto(rulesUrl);
    await row.getByRole("button", { name: /^Dùng mặc định/ }).click();
    await expect(row.getByText("Đã thay đổi")).toHaveCount(0);
    await owner.page.goto(formUrl(baseURL, m.f));
    await expect(owner.page.getByTestId("registration-form-placeholder-mark")).toBeVisible();
  } finally {
    await clearSettings(A, [POLICY_KEY]);
    await owner.context.close();
  }
});

test("AC1: with no schedule the form shows the default one-instalment note and writes one entry", async ({ browser, baseURL }, info) => {
  const m = await make(info, "N", { schedule: "none" });
  const { page, ua, context } = await asRole(browser, baseURL, "accountant");
  try {
    const since = new Date(Date.now() - 2000);
    await page.goto(formUrl(baseURL, m.f));
    await expect(page.getByTestId("registration-form-schedule-default")).toHaveText(
      "Chưa chia đợt: đóng một lần toàn bộ học phí áp dụng vào ngày bắt đầu.",
    );
    const rows = page.getByTestId("registration-form-schedule").locator("tbody tr");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Đợt 1/1");
    await expect(rows.first()).toContainText("04/01/2027");
    await expect(rows.first()).toContainText(vnd(m.price));
    await expect(page.getByTestId("registration-form-discount")).toContainText(`-${vnd(DISCOUNT)}`);
    const entries = (await auditEntriesTagged(A, AUDIT, ua, since)).filter((e) => e.entity_id === m.f.enrolmentId);
    expect(entries).toHaveLength(1);
    expect(entries[0].data).toMatchObject({ scheduleDefault: true, instalmentCount: 0 });
    await noOverflow(page);
    await shot(page, info, "registration-form-default-schedule");
  } finally {
    await context.close();
  }
});

test("AC1: an approved discount without a list price shows no discount line", async ({ page, baseURL }, info) => {
  const m = await make(info, "G", { schedule: "none" });
  await changeAgreedPrice(A, m.f.enrolmentId, m.price - 300_000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(formUrl(baseURL, m.f));
  await expect(page.getByTestId("registration-form-agreedPrice")).toContainText(vnd(m.price - 300_000));
  await expect(page.getByTestId("registration-form-listPrice")).toHaveCount(0);
  await expect(page.getByTestId("registration-form-discount")).toHaveCount(0);
});

test("AC4: a schedule that no longer adds up (price changed) shows the error state with a back link and writes no entry", async ({ browser, baseURL }, info) => {
  const m = await make(info, "M", { schedule: "three" });
  await changeAgreedPrice(A, m.f.enrolmentId, m.price - 200_000);
  const { page, ua, context } = await asRole(browser, baseURL, "accountant");
  try {
    const since = new Date(Date.now() - 2000);
    await page.goto(formUrl(baseURL, m.f));
    const blocked = page.getByTestId("registration-form-blocked");
    await expect(blocked).toContainText("Chưa in được phiếu ghi danh");
    await expect(blocked).toContainText("Lịch đóng học phí không khớp với học phí áp dụng. Vui lòng sửa lịch đóng trước khi in phiếu ghi danh.");
    await expect(page.getByTestId("registration-form-paper")).toHaveCount(0);
    await expect(page.getByTestId("registration-form-print")).toHaveCount(0);
    await noOverflow(page);
    await shot(page, info, "registration-form-mismatch");
    const back = blocked.getByRole("link", { name: "Quay lại lịch đóng học phí" });
    await expect(back).toHaveAttribute("href", `/staff/students/${m.f.studentId}/enrolments/${m.f.enrolmentId}`);
    await page.reload();
    await back.click();
    await expect(page).toHaveURL(enrolmentUrl(baseURL, m.f));
    expect((await auditEntriesTagged(A, AUDIT, ua, since)).filter((e) => e.entity_id === m.f.enrolmentId)).toEqual([]);
  } finally {
    await context.close();
  }
});

test("AC4: an enrolment without an agreed price shows the error state and writes no entry", async ({ browser, baseURL }, info) => {
  const m = await make(info, "U", { unpriced: true });
  const { page, ua, context } = await asRole(browser, baseURL, "owner");
  try {
    const since = new Date(Date.now() - 2000);
    await page.goto(formUrl(baseURL, m.f));
    const blocked = page.getByTestId("registration-form-blocked");
    await expect(blocked).toContainText("Ghi danh này chưa có học phí áp dụng nên chưa in được phiếu ghi danh.");
    await expect(blocked.getByRole("link", { name: "Quay lại lịch đóng học phí" })).toBeVisible();
    await expect(page.getByTestId("registration-form-paper")).toHaveCount(0);
    expect((await auditEntriesTagged(A, AUDIT, ua, since)).filter((e) => e.entity_id === m.f.enrolmentId)).toEqual([]);
    await noOverflow(page);
  } finally {
    await context.close();
  }
});

test("AC5: HR and teachers get 403 (audited permission.denied) and no entry; other branch, other tenant and bad ids are 404", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const m = await make(info, "X", { schedule: "three" });
  const since = new Date(Date.now() - 2000);

  for (const role of ["hr", "teacher"]) {
    const { page, ua, context } = await asRole(browser, baseURL, role);
    try {
      const user = seedUser(A, role);
      const before = await deniedEntriesTagged(A, user.id, ua);
      await page.goto(formUrl(baseURL, m.f));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(page.getByText(m.name)).toHaveCount(0);
      await expect(page.getByTestId("registration-form-paper")).toHaveCount(0);
      await expect(page.getByTestId("registration-form-print")).toHaveCount(0);
      const denied = newEntries(before, await deniedEntriesTagged(A, user.id, ua));
      expect(denied, `${role}: one permission.denied`).toHaveLength(1);
      expect(denied[0].data).toMatchObject({ role });
      expect(await auditEntriesTagged(A, AUDIT, ua, since)).toEqual([]);
    } finally {
      await context.close();
    }
  }

  // Sales of center A work at branch 2 only: the branch-1 form does not exist for them.
  const sales = await asRole(browser, baseURL, "sales");
  try {
    await sales.page.goto(formUrl(baseURL, m.f));
    await expect(sales.page.getByText(NOT_FOUND)).toBeVisible();
    await expect(sales.page.getByText(m.name)).toHaveCount(0);
    // Malformed ids, an unknown enrolment, and another student's id on a real enrolment are 404 too.
    const base = centerUrl(baseURL, CENTER_A.label, "/staff/students");
    const zero = "00000000-0000-4000-8000-000000000000";
    for (const path of [`/khong-phai-uuid/enrolments/${m.f.enrolmentId}`, `/${m.f.studentId}/enrolments/khong-phai-uuid`, `/${zero}/enrolments/${zero}`]) {
      await sales.page.goto(`${base}${path}/registration-form`);
      await expect(sales.page.getByText(NOT_FOUND)).toBeVisible();
    }
    expect(await auditEntriesTagged(A, AUDIT, sales.ua, since)).toEqual([]);
  } finally {
    await sales.context.close();
  }
  // The branch manager works at branch 1 only: a branch-2 form is 404 for them.
  const other = await make(info, "Y", { branchId: B2.id, schedule: "three" });
  const bm = await asRole(browser, baseURL, "branch_manager");
  try {
    await bm.page.goto(formUrl(baseURL, other.f));
    await expect(bm.page.getByText(NOT_FOUND)).toBeVisible();
    await expect(bm.page.getByText(other.name)).toHaveCount(0);
    // Real enrolment, wrong student in the path: 404 for the owner too.
    await bm.page.goto(formUrl(baseURL, { ...m.f, studentId: "00000000-0000-4000-8000-0000000000aa" }));
    await expect(bm.page.getByText(NOT_FOUND)).toBeVisible();
    expect(await auditEntriesTagged(A, AUDIT, bm.ua, since)).toEqual([]);
  } finally {
    await bm.context.close();
  }
  // Another tenant: the owner of center B on center B's subdomain, with center A's ids.
  const b = await asRole(browser, baseURL, "owner", CENTER_B.label);
  try {
    await b.page.goto(formUrl(baseURL, m.f, CENTER_B.label));
    await expect(b.page.getByText(NOT_FOUND)).toBeVisible();
    await expect(b.page.getByText(m.name)).toHaveCount(0);
    // A's session cookie is host-bound: on center B's subdomain it is not a session.
    expect(await auditEntriesTagged(SEED.B, AUDIT, b.ua, since)).toEqual([]);
    expect(await auditEntriesTagged(A, AUDIT, b.ua, since)).toEqual([]);
  } finally {
    await b.context.close();
  }
  // Signed out: sent to sign-in, nothing shown.
  const anon = await browser.newContext();
  try {
    const p = await anon.newPage();
    await p.goto(formUrl(baseURL, m.f));
    await contentLoaded(p);
    await expect(p).toHaveURL(/\/login/);
    await expect(p.getByText(m.name)).toHaveCount(0);
  } finally {
    await anon.close();
  }
});
