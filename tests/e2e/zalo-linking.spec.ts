import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteZaloLinkingData, SEED } from "./db";
import { expectHydrated } from "./hydrated";
import { signIn } from "./sign-in";

// Issue #137, ADR 0029 "Screens": the Zalo card of the enrolment page, the badge and menu on the student profile,
// the QR dialog and the public page /zalo, at 375 px and 1280 px, with the roles that are refused. The phone and
// desktop projects run at once on one database, so each uses its own seeded children and removes what it made.

const records = SEED.A.records;
const tail = (id: string) => id.slice(-6);
/** The child, its one parent and (for the card) its enrolment, by the seed's running numbers. */
function family(student: string) {
  const s = records.students.find((x) => tail(x.id) === student)!;
  const guardianId = records.studentGuardians.find((l) => l.studentId === s.id)!.guardianId;
  return { studentId: s.id, guardianId, enrolmentId: records.enrolments.find((e) => e.studentId === s.id)!.id };
}
/** Branch 1 (the owner links and removes) and branch 2 (the seed's sales person works there). */
const own = (info: TestInfo) => family(info.project.name === "phone" ? "0a0001" : "0a0003");
const atBranch2 = (info: TestInfo) => family(info.project.name === "phone" ? "0a0002" : "0a0006");
/** The parent the seed links (seedInbound), with a child of branch 1. */
const seedLinked = () => family("0a0007");

const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);
const profile = (f: { studentId: string }) => `/staff/students/${f.studentId}`;
const enrolment = (f: { studentId: string; enrolmentId: string }) => `${profile(f)}/enrolments/${f.enrolmentId}`;

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function openQrFromProfile(page: Page) {
  const menu = page.getByTestId("profile-guardians").getByRole("button", { name: /^Tùy chọn Zalo của/ });
  await expectHydrated(menu);
  await menu.click();
  await page.getByRole("menuitem", { name: "Hiện mã QR" }).click();
}

test("AC: the owner shows the QR code, the parent page shows the code, the badge turns linked, and the link is removed", async ({ page, context, baseURL }, info) => {
  test.slow();
  const f = own(info);
  await deleteZaloLinkingData(SEED.A, f.guardianId);
  try {
    await signIn(page, baseURL, CENTER_A.label);
    await page.goto(url(baseURL, profile(f)));
    const badge = page.getByTestId("profile-guardians").getByTestId("zalo-badge");
    await expect(badge).toHaveText("Chưa liên kết Zalo");
    await noOverflow(page);

    await openQrFromProfile(page);
    const dialog = page.getByTestId("zalo-dialog");
    await expect(dialog.getByTestId("zalo-qr")).toBeVisible();
    const code = (await dialog.getByTestId("zalo-code").textContent())!.trim();
    expect(code).toMatch(/^LK(-[2-9A-HJ-NP-Z]{4}){3}$/);
    const link = await dialog.getByTestId("zalo-link").inputValue();
    expect(link).toContain(`${CENTER_A.label}.`);
    expect(link.endsWith(`/zalo#${code}`)).toBe(true);
    await expect(dialog.getByTestId("zalo-status")).toHaveAttribute("data-state", "waiting");
    await noOverflow(page);

    // The parent's page, without any sign-in: it names the center, no parent or child.
    const parent = await context.browser()!.newPage({ viewport: page.viewportSize()! });
    await parent.goto(url(baseURL, `/zalo#${code}`));
    await expect(parent.getByTestId("zalo-page-code")).toHaveText(code);
    await expect(parent.getByRole("heading", { level: 1 })).toContainText(CENTER_A.name);
    await expect(parent.getByRole("link", { name: "Mở Zalo" })).toHaveAttribute("href", `https://zalo.me/fake-oa-${CENTER_A.label}`);
    for (const g of records.guardians.filter((x) => x.id === f.guardianId)) await expect(parent.locator("body")).not.toContainText(g.fullName);
    await noOverflow(parent);
    await parent.close();

    // The simulator plays the parent and sends the code.
    const sim = await context.newPage();
    await sim.goto(url(baseURL, `/dev/zalo-inbound?guardian=${f.guardianId}`));
    await expectHydrated(sim.getByRole("button", { name: "Gửi mã liên kết" }));
    await sim.getByLabel("Mã liên kết").fill(code);
    await sim.getByRole("button", { name: "Gửi mã liên kết" }).click();
    await expect(sim.getByTestId("sim-result")).toHaveAttribute("data-outcome", "linked");
    await sim.close();

    await page.bringToFront();
    await expect(dialog.getByTestId("zalo-status")).toHaveAttribute("data-state", "linked", { timeout: 15_000 });
    await dialog.getByRole("button", { name: "Đóng" }).first().click();
    await expect(badge).toHaveText("Đã liên kết Zalo");
    // No Zalo id on the screen.
    await expect(page.locator("body")).not.toContainText(`sim-${f.guardianId}`);

    await page.getByTestId("profile-guardians").getByRole("button", { name: /^Tùy chọn Zalo của/ }).click();
    await page.getByRole("menuitem", { name: "Gỡ liên kết" }).click();
    const confirm = page.getByTestId("zalo-remove-dialog");
    await noOverflow(page);
    await confirm.getByRole("button", { name: "Gỡ liên kết" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(badge).toHaveText("Chưa liên kết Zalo");
  } finally {
    await deleteZaloLinkingData(SEED.A, f.guardianId);
  }
});

test("sales sees the card on the enrolment page and makes a code; a child of another branch is not found", async ({ page, baseURL }, info) => {
  const f = atBranch2(info);
  await deleteZaloLinkingData(SEED.A, f.guardianId);
  try {
    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(url(baseURL, enrolment(f)));
    const card = page.getByTestId("enrolment-zalo");
    await expect(card.getByTestId("zalo-badge")).toHaveAttribute("data-state", "none");
    const show = card.getByRole("button", { name: "Hiện mã QR" });
    await expectHydrated(show);
    await noOverflow(page);
    await show.click();
    await expect(page.getByTestId("zalo-dialog").getByTestId("zalo-qr")).toBeVisible();
    await noOverflow(page);

    await page.goto(url(baseURL, profile(seedLinked())));
    await expect(page.getByTestId("zalo-badge")).toHaveCount(0);
  } finally {
    await deleteZaloLinkingData(SEED.A, f.guardianId);
  }
});

test("the accountant sees the state only", async ({ page, baseURL }) => {
  const f = seedLinked();
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL, enrolment(f)));
  const card = page.getByTestId("enrolment-zalo");
  await expect(card.getByTestId("zalo-badge")).toHaveText("Đã liên kết Zalo");
  await expect(card.getByRole("button", { name: "Hiện mã QR" })).toHaveCount(0);
  await noOverflow(page);
  await page.goto(url(baseURL, profile(f)));
  await expect(page.getByTestId("profile-guardians").getByTestId("zalo-badge")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Tùy chọn Zalo của/ })).toHaveCount(0);
});

for (const role of ["hr", "teacher"]) {
  test(`a ${role} sees no Zalo state and is refused a code`, async ({ page, browser, baseURL }, info) => {
    const f = own(info);
    for (const path of [profile(seedLinked()), enrolment(seedLinked())]) {
      await signIn(page, baseURL, CENTER_A.label, role);
      await page.goto(url(baseURL, path));
      await expect(page.getByText("Vai trò hoặc chi nhánh của bạn không được phép")).toBeVisible();
      await expect(page.getByTestId("zalo-badge")).toHaveCount(0);
      await page.context().clearCookies();
    }

    // A screen the owner left open, now with this role's cookie: the action itself refuses.
    await signIn(page, baseURL, CENTER_A.label);
    await page.goto(url(baseURL, profile(f)));
    await expectHydrated(page.getByRole("button", { name: /^Tùy chọn Zalo của/ }));
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signIn(otherPage, baseURL, CENTER_A.label, role);
    await page.context().clearCookies();
    await page.context().addCookies(await other.cookies());
    await other.close();
    await openQrFromProfile(page);
    await expect(page.getByTestId("zalo-dialog-error")).toContainText("không được phép");
    await expect(page.getByTestId("zalo-code")).toHaveCount(0);
  });
}

test("/zalo without a code asks for one, and the root domain has no page", async ({ page, baseURL }) => {
  await page.goto(url(baseURL, "/zalo"));
  await expect(page.getByTestId("zalo-page")).toHaveAttribute("data-state", "no-code");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Chưa có mã liên kết");
  await noOverflow(page);
  await page.goto(url(baseURL, "/zalo#khong-phai-ma"));
  await expect(page.getByTestId("zalo-page")).toHaveAttribute("data-state", "no-code");
  const res = await page.goto(new URL("/zalo", baseURL).toString());
  expect(res?.status()).toBe(404);
});

test("the owner sees the invitation: a Zalo-only message type with its link parameter and no SMS text", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(url(baseURL, "/staff/settings/messages"));
  const item = page.getByTestId("type-zalo_follow_invite");
  await expect(item).toContainText("Mời theo dõi Zalo");
  await expect(item.getByTestId("type-zalo-only")).toHaveText("Chỉ gửi qua Zalo");
  await noOverflow(page);

  await item.getByTestId("edit-zalo_follow_invite").click();
  await expect(page.getByTestId("invite-note")).toBeVisible();
  const zalo = page.getByTestId("editor-zalo");
  await expect(zalo.getByTestId("editor-body")).toHaveValue(/Liên kết Zalo: \{lien_ket_zalo\}/);
  await expect(zalo.getByTestId("param-lien_ket_zalo")).toBeVisible();
  await expect(zalo.getByTestId("editor-zalo-only")).toBeVisible();
  await expect(page.getByTestId("editor-sms")).toHaveCount(0);
  await noOverflow(page);
});
