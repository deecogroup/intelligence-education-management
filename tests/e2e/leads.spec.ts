import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, auditEntriesTagged, auditMarker, deleteLeadAssignmentFixtures, deniedEntriesOf, insertLeadFixture, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";
import { contentLoaded } from "./loaded";
import { localDaysFromNow } from "./local-date";
import { uniqueFakePhone } from "./fake-phone";
import { isoToDmy } from "./date-fields";

// Issue #108: sales add a lead and move it through the pipeline; the accountant reads only; HR and
// teachers are refused. The board is a column per stage at 1280 px and a stage tab strip at
// 375 px. Leads made here use fresh fake phones (0100 1-9xx xxx); seed records stay untouched.
// Set LEAD_SHOTS_DIR to also save screenshots of the screens.
const A = SEED.A;
const isPhone = (info: TestInfo) => info.project.name === "phone";
const SHOTS = process.env.LEAD_SHOTS_DIR;

const freshPhone = uniqueFakePhone;
const spaced = (p: string) => `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}`;
const inDays = localDaysFromNow;

async function shot(
  page: Page,
  info: TestInfo,
  name: string,
  opts: { fullPage?: boolean } = {},
) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({
    path: path.join(SHOTS, `${name}-${isPhone(info) ? "375" : "1280"}.png`),
    fullPage: opts.fullPage ?? true,
  });
}

/** Phones show one stage at a time: open its tab first. */
async function showStage(page: Page, info: TestInfo, stage: string) {
  if (isPhone(info)) await page.getByTestId(`lead-tab-${stage}`).click();
}

const cardOf = (page: Page, name: string): Locator =>
  page.getByTestId("lead-card").filter({ hasText: name });

async function addLead(
  page: Page,
  baseURL: string | undefined,
  f: {
    student: string;
    parent: string;
    phone: string;
    source?: string;
    note?: string;
    followUp?: string;
  },
) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads/new"));
  await page.getByLabel("Họ tên học viên").fill(f.student);
  await page.getByLabel("Số điện thoại phụ huynh").fill(spaced(f.phone));
  await page
    .getByLabel("Nguồn")
    .selectOption({ label: f.source ?? "Facebook" });
  await page.getByLabel("Mục tiêu học").fill("Giao tiếp cơ bản");
  if (f.note) await page.getByLabel("Ghi chú").fill(f.note);
  if (f.followUp)
    await page.getByLabel("Ngày liên hệ tiếp theo").fill(isoToDmy(f.followUp));
  // An existing parent is shown by name and cannot be retyped, so only a new parent gets a name.
  if (f.parent) await page.getByLabel("Họ tên phụ huynh").fill(f.parent);
}

test("sales adds a lead, moves it through the stages, and lost needs a reason", async ({
  page,
  baseURL,
}, info) => {
  const since = new Date(Date.now() - 1000);
  const sales = seedUser(A, "sales");
  const student = `Bé Tiềm Năng ${info.project.name} ${Date.now() % 1000000} (Mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Học viên tiềm năng" }),
  ).toBeVisible();
  // The board: a column per stage (a tab strip on phones).
  if (isPhone(info))
    await expect(page.getByTestId("lead-stage-tabs")).toBeVisible();
  else await expect(page.getByTestId("lead-stage-tabs")).toBeHidden();
  await shot(page, info, "leads-board");

  await page.getByTestId("add-lead").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Thêm học viên tiềm năng" }),
  ).toBeVisible();
  // Nothing filled, a bad phone and no source: errors next to the fields, in Vietnamese.
  const leadForm = page.getByTestId("lead-form");
  await leadForm.getByLabel("Số điện thoại phụ huynh").fill("12345");
  await page.getByTestId("lead-save").click();
  await expect(
    page.getByText("Vui lòng nhập thông tin này.").first(),
  ).toBeVisible();
  await expect(
    page.getByText("Số điện thoại không hợp lệ.", { exact: false }),
  ).toBeVisible();
  await expect(leadForm.getByLabel("Nguồn")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(leadForm.getByLabel("Họ tên học viên")).toHaveAttribute(
    "aria-invalid",
    "true",
  );

  await addLead(page, baseURL, {
    student,
    parent: "Phụ Huynh E2E (Mẫu)",
    phone: freshPhone(),
    note: "Hỏi lớp buổi tối",
    followUp: inDays(4),
  });
  await shot(page, info, "leads-form");
  await page.getByTestId("lead-save").click();
  await expect(page).toHaveURL(
    centerUrl(baseURL, CENTER_A.label, "/staff/leads"),
  );
  const card = cardOf(page, student);
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute("data-stage", "enquiry");
  // Their own lead is highlighted (AC5).
  await expect(card).toHaveAttribute("data-own", "true");
  await expect(card).toContainText("Của tôi");
  await expect(card).toContainText("Facebook");
  await expect(card.getByTestId("lead-card-note")).toContainText(
    "Hỏi lớp buổi tối",
  );

  // Move it to the placement test with a note.
  await card.getByTestId("move-lead").click();
  const dialog = page.getByTestId("move-lead-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("move-stage").selectOption("placement_test");
  await dialog.getByTestId("move-note").fill("Hẹn kiểm tra thứ bảy");
  await shot(page, info, "leads-move-dialog", { fullPage: false });
  await dialog.getByTestId("move-lead-submit").click();
  await expect(dialog).toBeHidden();
  await showStage(page, info, "placement_test");
  await expect(
    page
      .getByTestId("lead-column-placement_test")
      .getByTestId("lead-card")
      .filter({ hasText: student }),
  ).toHaveCount(1);

  // Lost needs a reason.
  await page
    .getByTestId("lead-column-placement_test")
    .getByTestId("lead-card")
    .filter({ hasText: student })
    .getByTestId("move-lead")
    .click();
  await dialog.getByTestId("move-stage").selectOption("lost");
  await expect(dialog.getByTestId("move-lost-reason")).toBeVisible();
  await dialog.getByTestId("move-lead-submit").click();
  await expect(dialog.getByTestId("move-lost-reason-error")).toHaveText(
    "Vui lòng chọn lý do không ghi danh.",
  );
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("move-lost-reason").selectOption("price");
  await dialog.getByTestId("move-lead-submit").click();
  await expect(dialog).toBeHidden();
  await showStage(page, info, "lost");
  const lost = page
    .getByTestId("lead-column-lost")
    .getByTestId("lead-card")
    .filter({ hasText: student });
  await expect(lost).toHaveCount(1);
  await expect(lost).toContainText("Lý do: Học phí");

  // The history is on the student's profile.
  await lost.getByTestId("lead-card-link").click();
  await expect(
    page.getByRole("heading", { level: 1, name: student }),
  ).toBeVisible();
  const history = page.getByTestId("profile-lead-history");
  await expect(
    history.getByRole("heading", { level: 2, name: "Lịch sử tư vấn" }),
  ).toBeVisible();
  await expect(history.getByTestId("lead-history-event")).toHaveCount(3);
  await expect(page.getByTestId("lead-current-note")).toContainText(
    "Hỏi lớp buổi tối",
  );
  await expect(history).toContainText(
    "Chuyển từ Kiểm tra đầu vào sang Không ghi danh",
  );
  await expect(history).toContainText("Lý do: Học phí");
  await expect(history).toContainText("Ghi chú: Hẹn kiểm tra thứ bảy");
  await expect(history).toContainText(
    "Thêm vào quy trình tư vấn, giai đoạn Mới liên hệ",
  );

  const created = await auditEntriesOf(A, sales.id, "lead.created", since);
  expect(
    created.some(
      (e) =>
        e.branch_id === A.branches[1].id &&
        e.data?.memoSet === true &&
        e.data?.followUpSet === true,
    ),
  ).toBe(true);
  const moved = await auditEntriesOf(A, sales.id, "lead.moved", since);
  expect(
    moved.filter(
      (e) =>
        e.entity_type === "student" &&
        e.data?.toStage === "lost" &&
        e.data?.lostReason === "price",
    ),
  ).not.toHaveLength(0);
  expect(
    (await auditEntriesOf(A, sales.id, "lead.list_viewed", since)).length,
  ).toBeGreaterThan(0);
});

test("the list view and its filters; the sibling hint and the duplicate warning on the form", async ({
  page,
  baseURL,
}, info) => {
  const phone = freshPhone();
  const stamp = `${info.project.name} ${Date.now() % 1000000}`;
  const first = `Bé Cả ${stamp} (Mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await addLead(page, baseURL, {
    student: first,
    parent: "Phụ Huynh Danh Sách (Mẫu)",
    phone,
    source: "Zalo",
  });
  await page.getByTestId("lead-save").click();
  await expect(page).toHaveURL(
    centerUrl(baseURL, CENTER_A.label, "/staff/leads"),
  );

  // Another child of the same parent: the form finds the parent and links the sibling.
  await addLead(page, baseURL, {
    student: `Bé Út ${stamp} (Mẫu)`,
    parent: "",
    phone: `+84 ${phone.slice(1)}`,
  });
  await expect(page.getByTestId("existing-parent")).toContainText(
    "Phụ Huynh Danh Sách (Mẫu)",
  );
  await expect(page.getByTestId("existing-parent")).toContainText(first);
  // The same name with the same phone is warned before saving, and saved only when confirmed.
  await page.getByLabel("Họ tên học viên").fill(first);
  await page.getByTestId("lead-save").click();
  const warning = page.getByTestId("duplicate-warning");
  await expect(warning).toBeVisible();
  await expect(warning).toHaveAttribute("data-match", "likely");
  await expect(warning).toContainText("Có thể đã có hồ sơ của học viên này");
  await warning.getByTestId("duplicate-confirm").check();
  await page.getByTestId("lead-save").click();
  await expect(page).toHaveURL(
    centerUrl(baseURL, CENTER_A.label, "/staff/leads"),
  );

  // List view with filters kept in the URL.
  await page.getByRole("link", { name: "Danh sách", exact: true }).click();
  await expect(page).toHaveURL(/view=list/);
  const filters = page.getByTestId("lead-filters");
  const rows = isPhone(info)
    ? page.getByTestId("lead-cards")
    : page.getByTestId("lead-table");
  await expect(rows).toContainText(first);
  await shot(page, info, "leads-list");
  await filters
    .getByLabel("Nguồn", { exact: true })
    .selectOption({ label: "Zalo" });
  await filters.getByLabel("Liên hệ tiếp theo").selectOption("not_set");
  await page.getByRole("button", { name: "Lọc", exact: true }).click();
  await expect(page).toHaveURL(/source=/);
  await expect(page).toHaveURL(/followUp=not_set/);
  await expect(rows).toContainText(first);
  await expect(rows).not.toContainText("Facebook");
  await page.reload();
  await expect(filters.getByLabel("Liên hệ tiếp theo")).toHaveValue("not_set");
  // A filter that matches nothing says so.
  await filters.getByLabel("Liên hệ tiếp theo").selectOption("overdue");
  await filters.getByLabel("Người phụ trách").selectOption("unassigned");
  await page.getByRole("button", { name: "Lọc", exact: true }).click();
  await expect(
    page.getByText("Không có học viên tiềm năng phù hợp"),
  ).toBeVisible();
});

test("the accountant sees the pipeline but cannot add or move leads", async ({
  page,
  baseURL,
}) => {
  const since = new Date(Date.now() - 1000);
  const accountant = seedUser(A, "accountant");
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Học viên tiềm năng" }),
  ).toBeVisible();
  await expect(page.getByTestId("lead-card").first()).toBeAttached();
  await expect(page.getByTestId("add-lead")).toHaveCount(0);
  await expect(page.getByTestId("move-lead")).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?view=list"));
  await contentLoaded(page);
  await expect(page.getByTestId("move-lead")).toHaveCount(0);
  // The form is refused, and the refusal is audited.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads/new"));
  await expect(
    page.getByText("Bạn không có quyền xem trang này"),
  ).toBeVisible();
  await expect(page.getByTestId("lead-form")).toHaveCount(0);
  const denied = await deniedEntriesOf(A, accountant.id, since);
  expect(
    denied.filter((d) => d.data?.permission === "leads.write").length,
  ).toBeGreaterThanOrEqual(1);
});

for (const role of ["hr", "teacher"] as const) {
  test(`${role} is refused the pipeline (403) and does not see it in the menu`, async ({
    page,
    baseURL,
  }) => {
    const since = new Date(Date.now() - 1000);
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
    await expect(
      page.getByText("Bạn không có quyền xem trang này"),
    ).toBeVisible();
    await expect(page.getByTestId("lead-card")).toHaveCount(0);
    await expect(page.getByTestId("add-lead")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Học viên tiềm năng" }),
    ).toHaveCount(0);
    const lead = A.records.growth.leads[0];
    await page.goto(
      centerUrl(baseURL, CENTER_A.label, `/staff/students/${lead.studentId}`),
    );
    await contentLoaded(page);
    await expect(page.getByTestId("profile-lead-history")).toHaveCount(0);
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(
      denied.filter((d) => d.data?.permission === "leads.read").length,
    ).toBeGreaterThanOrEqual(1);
  });
}

test("a branch manager sees the pipeline of their branch; a branch outside the list is refused", async ({
  page,
  baseURL,
}) => {
  const since = new Date(Date.now() - 1000);
  const manager = seedUser(A, "branch_manager");
  const [b1, b2] = A.branches;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?view=list"));
  const seedB1 = A.records.students.find(
    (s) =>
      s.id ===
      A.records.growth.leads.find((l) => l.branchId === b1.id)!.studentId,
  )!;
  const seedB2 = A.records.students.find(
    (s) =>
      s.id ===
      A.records.growth.leads.find((l) => l.branchId === b2.id)!.studentId,
  )!;
  await expect(page.getByText(seedB1.fullName).first()).toBeAttached();
  await expect(page.getByText(seedB2.fullName)).toHaveCount(0);
  await page.goto(
    centerUrl(baseURL, CENTER_A.label, `/staff/leads?branch=${b2.id}`),
  );
  await expect(
    page.getByText("Bạn không có quyền xem trang này"),
  ).toBeVisible();
  const denied = await deniedEntriesOf(A, manager.id, since);
  expect(
    denied.filter(
      (d) => d.data?.permission === "leads.read" && d.branch_id === b2.id,
    ).length,
  ).toBeGreaterThanOrEqual(1);
});

test("each load of the lead list writes exactly one lead.list_viewed entry (issue #314)", async ({ browser, baseURL }) => {
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, test.info().project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "lead.list_viewed", ua, since)).length;
  try {
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    // A soft navigation to the list view (the link is prefetched), then a reload: one entry each.
    await page.getByRole("link", { name: "Danh sách", exact: true }).click();
    await expect(page).toHaveURL(/view=list/);
    await page.waitForTimeout(700);
    expect(await count()).toBe(2);
    await page.reload();
    await expect(page.getByTestId("lead-filters")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(3);
  } finally {
    await context.close();
  }
});

test("moving a lead refreshes the board without a new lead.list_viewed entry (issue #314)", async ({ browser, baseURL }, info) => {
  const name = `Bé Xem Một Lần ${info.project.name} ${Date.now() % 1000000} (Mẫu)`;
  await insertLeadFixture(A, { name, branchId: A.branches[0].id, assignee: null });
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "lead.list_viewed", ua, since)).length;
  try {
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
    const card = cardOf(page, name);
    await expect(card).toHaveCount(1);
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    await card.getByTestId("move-lead").click();
    const dialog = page.getByTestId("move-lead-dialog");
    await dialog.getByTestId("move-stage").selectOption("placement_test");
    await dialog.getByTestId("move-lead-submit").click();
    await expect(dialog).toBeHidden();
    await showStage(page, info, "placement_test");
    await expect(page.getByTestId("lead-column-placement_test").getByTestId("lead-card").filter({ hasText: name })).toHaveCount(1);
    await page.waitForTimeout(1000);
    expect(await count()).toBe(1);
  } finally {
    await context.close();
    await deleteLeadAssignmentFixtures(A, { studentNames: [name], userIds: [] });
  }
});
