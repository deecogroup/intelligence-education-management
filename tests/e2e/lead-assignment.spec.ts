import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  clearSettings,
  deleteLeadAssignmentFixtures,
  deniedEntriesOf,
  disableUser,
  insertLeadFixture,
  insertSalesUserFixture,
  leadAssigneeOf,
  putSetting,
  SEED,
  seedUser,
} from "./db";
import { signIn } from "./sign-in";

// Issue #109: new leads are shared out round-robin, managers reassign from a card, sales only take
// unassigned leads, leads of staff who left show under "unassigned" with a "has left" badge, and
// the auto option is hidden when the center lets managers choose. Fake data only: an extra fake
// sales user per test, fresh fake phones (0100 9xx xxx), everything removed afterwards.
// Set LEAD_SHOTS_DIR to also save screenshots.
const A = SEED.A;
const [, B2] = A.branches;
const isPhone = (info: TestInfo) => info.project.name === "phone";
const SHOTS = process.env.LEAD_SHOTS_DIR;
const seedSales = seedUser(A, "sales");

const freshPhone = () => `0100${String(900000 + Math.floor(Math.random() * 99999)).padStart(6, "0")}`;
const stamp = (info: TestInfo) => `${info.project.name} ${Date.now() % 1000000}`;

async function shot(page: Page, info: TestInfo, name: string, opts: { fullPage?: boolean } = {}) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}-${isPhone(info) ? "375" : "1280"}.png`), fullPage: opts.fullPage ?? true });
}

/** A card (phone, board) or table row (desktop, list) of a lead. */
const itemOf = (page: Page, info: TestInfo, name: string) =>
  (isPhone(info) ? page.getByTestId("lead-card") : page.getByTestId("lead-row")).filter({ hasText: name });

type Fixtures = { students: string[]; users: string[] };
const fixtures = (): Fixtures => ({ students: [], users: [] });
async function cleanup(f: Fixtures) {
  await deleteLeadAssignmentFixtures(A, { studentNames: f.students, userIds: f.users, pointer: { branchId: B2.id, lastUserId: seedSales.id } });
}
async function newSales(f: Fixtures, fullName: string) {
  const id = randomUUID();
  f.users.push(id);
  await insertSalesUserFixture(A, { id, fullName, branchId: B2.id });
  return id;
}
async function newLead(f: Fixtures, name: string, assignee: string | null) {
  f.students.push(name);
  return insertLeadFixture(A, { name, branchId: B2.id, assignee });
}

test("a manager adds a lead for a chosen salesperson, reassigns it from its card, and the profile shows the history", async ({ page, baseURL }, info) => {
  const f = fixtures();
  const since = new Date(Date.now() - 1000);
  const owner = seedUser(A, "owner");
  const salesName = `Tư vấn E2E ${stamp(info)} (Mẫu)`;
  const student = `Bé Giao E2E ${stamp(info)} (Mẫu)`;
  f.students.push(student);
  try {
    const extra = await newSales(f, salesName);
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads/new"));
    await page.getByLabel("Họ tên học viên").fill(student);
    await page.getByTestId("lead-form").getByLabel("Chi nhánh").selectOption({ label: B2.name });
    // Round-robin mode: auto is the default; the picker offers the branch's people only.
    const assignee = page.getByTestId("lead-assignee");
    await expect(assignee).toHaveValue("auto");
    await expect(assignee.locator("option", { hasText: "Tự động chia lượt" })).toHaveCount(1);
    await expect(assignee.locator("option", { hasText: salesName })).toHaveCount(1);
    await expect(assignee.locator("option", { hasText: seedUser(A, "branch_manager").fullName })).toHaveCount(0);
    await page.getByLabel("Số điện thoại phụ huynh").fill(freshPhone().replace(/^(\d{4})(\d{3})(\d+)$/, "$1 $2 $3"));
    await page.getByLabel("Nguồn").selectOption({ label: "Facebook" });
    await page.getByLabel("Họ tên phụ huynh").fill("Phụ huynh E2E Giao (Mẫu)");
    await assignee.selectOption({ label: salesName });
    await shot(page, info, "assign-new-lead-form");
    await page.getByTestId("lead-save").click();
    await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));

    const card = page.getByTestId("lead-card").filter({ hasText: student });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(salesName);
    expect(await leadAssigneeOf(A, (await studentIdOfCard(card)) as string)).toBe(extra);

    // Reassign to the seed's salesperson with a note.
    await card.getByTestId("assign-lead").click();
    const dialog = page.getByTestId("assign-lead-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("assign-user").locator("option", { hasText: salesName })).toHaveCount(0); // the current one is not offered again
    await expect(dialog.getByTestId("assign-user").locator("option", { hasText: "Bỏ người phụ trách" })).toHaveCount(1);
    await dialog.getByTestId("assign-user").selectOption({ label: seedSales.fullName });
    await dialog.getByTestId("assign-note").fill("Bạn này nói tiếng Anh tốt hơn");
    await shot(page, info, "assign-dialog", { fullPage: false });
    await dialog.getByTestId("assign-lead-submit").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("lead-card").filter({ hasText: student })).toContainText(seedSales.fullName);

    // The profile shows the change (old and new salesperson) and the current salesperson.
    await page.getByTestId("lead-card").filter({ hasText: student }).getByTestId("lead-card-link").click();
    const history = page.getByTestId("profile-lead-history");
    await expect(history).toContainText(`Đổi người phụ trách từ ${salesName} sang ${seedSales.fullName}`);
    await expect(history).toContainText("Ghi chú: Bạn này nói tiếng Anh tốt hơn");
    await expect(page.getByTestId("profile-lead-assignee")).toContainText(`Người phụ trách: ${seedSales.fullName}`);
    await expect(page.getByTestId("profile-lead-assignee").getByTestId("assign-lead")).toBeVisible(); // the same dialog on the profile
    await shot(page, info, "assign-profile");

    const assigned = await auditEntriesOf(A, owner.id, "lead.assigned", since);
    expect(assigned.some((e) => e.data?.mode === "manual" && e.data?.fromUserId === extra && e.data?.toUserId === seedSales.id && e.data?.memoSet === true)).toBe(true);
    const created = await auditEntriesOf(A, owner.id, "lead.created", since);
    expect(created.some((e) => e.data?.assignment === "chosen" && e.data?.assignedUserId === extra)).toBe(true);
  } finally {
    await cleanup(f);
  }
});

async function studentIdOfCard(card: ReturnType<Page["getByTestId"]>) {
  const href = await card.getByTestId("lead-card-link").getAttribute("href");
  return href?.split("/").pop() ?? null;
}

test("sales have no reassign control; they can take an unassigned lead but no one else's", async ({ page, baseURL }, info) => {
  const f = fixtures();
  const since = new Date(Date.now() - 1000);
  const stampText = stamp(info);
  const others = `Bé Giao E2E của người khác ${stampText} (Mẫu)`;
  const free = `Bé Giao E2E chưa giao ${stampText} (Mẫu)`;
  try {
    const extra = await newSales(f, `Tư vấn E2E ${stampText} (Mẫu)`);
    await newLead(f, others, extra);
    const freeId = await newLead(f, free, null);

    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?view=list"));
    const mine = itemOf(page, info, others);
    await expect(mine).toHaveCount(1);
    // Someone else's lead: move yes, reassign no, take no.
    await expect(mine.getByTestId("move-lead")).toBeVisible();
    await expect(page.getByTestId("assign-lead")).toHaveCount(0);
    await expect(mine.getByTestId("take-lead")).toHaveCount(0);
    // An unassigned lead: take.
    const row = itemOf(page, info, free);
    await expect(row).toContainText("Chưa có người phụ trách");
    await shot(page, info, "assign-sales-take");
    await row.getByTestId("take-lead").click();
    await expect(page.getByText("Bạn đã nhận phụ trách học viên này.")).toBeVisible();
    await expect(itemOf(page, info, free).getByTestId("take-lead")).toHaveCount(0);
    await expect(itemOf(page, info, free)).toContainText(seedSales.fullName);
    expect(await leadAssigneeOf(A, freeId)).toBe(seedSales.id);
    const assigned = await auditEntriesOf(A, seedSales.id, "lead.assigned", since);
    expect(assigned.some((e) => e.data?.mode === "take" && e.data?.toUserId === seedSales.id)).toBe(true);
    // The take button is gone once it is theirs; nothing offers a reassignment.
    await expect(page.getByTestId("assign-lead")).toHaveCount(0);
    expect((await deniedEntriesOf(A, seedSales.id, since)).filter((d) => d.data?.permission === "lead_assignment.write")).toHaveLength(0);
  } finally {
    await cleanup(f);
  }
});

test("a lead of a salesperson who left shows under unassigned with a badge, and a manager gives it to someone", async ({ page, baseURL }, info) => {
  const f = fixtures();
  const stampText = stamp(info);
  const leftName = `Tư vấn đã nghỉ E2E ${stampText} (Mẫu)`;
  const student = `Bé Giao E2E nghỉ ${stampText} (Mẫu)`;
  try {
    const extra = await newSales(f, leftName);
    const studentId = await newLead(f, student, extra);
    await disableUser(A, extra);
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?assigned=unassigned"));
    const card = page.getByTestId("lead-card").filter({ hasText: student });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(leftName);
    await expect(card.getByTestId("assignee-left")).toHaveText("Đã nghỉ việc");
    await expect(page.getByTestId("lead-filters")).toContainText("Gồm cả học viên của nhân viên đã nghỉ việc");
    await card.scrollIntoViewIfNeeded();
    await shot(page, info, "assign-left-badge", { fullPage: false });
    // The same lead is not under their own filter for a healthy salesperson, and shows in the list view.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?view=list&assigned=unassigned"));
    await expect(itemOf(page, info, student).getByTestId("assignee-left").first()).toBeVisible();
    // The manager gives it to the seed's salesperson: it leaves the filter.
    await itemOf(page, info, student).getByTestId("assign-lead").click();
    const dialog = page.getByTestId("assign-lead-dialog");
    await expect(dialog).toContainText("(đã nghỉ việc)");
    await expect(dialog.getByTestId("assign-user").locator("option", { hasText: leftName })).toHaveCount(0);
    await dialog.getByTestId("assign-user").selectOption({ label: seedSales.fullName });
    await dialog.getByTestId("assign-lead-submit").click();
    await expect(dialog).toBeHidden();
    await expect(itemOf(page, info, student)).toHaveCount(0);
    expect(await leadAssigneeOf(A, studentId)).toBe(seedSales.id);
  } finally {
    await cleanup(f);
  }
});

test("the auto option is offered only while the center shares leads out in turn", async ({ page, baseURL }, info) => {
  // The mode is a center-wide setting, and specs run in parallel workers (phone and desktop
  // projects, other files). Center A's mode must stay "round_robin" for them, so this test flips
  // center B's mode, which no other spec reads, and runs once (desktop) so the two widths do not
  // flip it under each other.
  test.skip(isPhone(info), "flips a center-wide setting: desktop run only");
  const B = SEED.B;
  try {
    await clearSettings(B, ["leads.assignment_mode"]);
    await signIn(page, baseURL, CENTER_B.label, "sales");
    await page.goto(centerUrl(baseURL, CENTER_B.label, "/staff/leads/new"));
    const select = page.getByTestId("lead-assignee");
    await expect(select).toHaveValue("me");
    await expect(select.locator("option")).toHaveText(["Tôi", "Tự động chia lượt"]);
    await putSetting(B, "leads.assignment_mode", "manual");
    await page.reload();
    await expect(select.locator("option")).toHaveText(["Tôi"]);
    await expect(page.getByTestId("lead-form")).toContainText("Trung tâm đang để quản lý chọn người phụ trách");
    // The owner's picker starts at "not chosen" and has no auto entry.
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_B.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_B.label, "/staff/leads/new"));
    const ownerSelect = page.getByTestId("lead-assignee");
    await expect(ownerSelect).toHaveValue("");
    await expect(ownerSelect.locator("option", { hasText: "Tự động chia lượt" })).toHaveCount(0);
    await expect(ownerSelect.locator("option").first()).toHaveText("Chưa chọn người phụ trách");
    // Center A is untouched by center B's setting.
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads/new"));
    await expect(page.getByTestId("lead-assignee").locator("option", { hasText: "Tự động chia lượt" })).toHaveCount(1);
  } finally {
    await clearSettings(B, ["leads.assignment_mode"]);
  }
});

test("the accountant cannot reassign or take leads", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?view=list"));
  await expect(page.getByTestId("lead-card").first()).toBeAttached();
  await expect(page.getByTestId("assign-lead")).toHaveCount(0);
  await expect(page.getByTestId("take-lead")).toHaveCount(0);
});
