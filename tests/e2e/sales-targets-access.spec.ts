import {
  expect,
  test,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditMarker,
  changeSalesTargetBehindTheScreen,
  clearSettings,
  deleteSalesTargetsOf,
  deniedEntriesTagged,
  holdFixtureLock,
  insertSalesTargetFixture,
  putSetting,
  salesTargetAuditActions,
  salesTargetRowsOf,
  SEED,
  seedUser,
  withTargetSettingLock,
} from "./db";
import { SESSION_COOKIE, signIn } from "./sign-in";

// Monthly sales targets (issue #150), the gaps the main spec leaves, on the seeded fake center A:
// - AC3: a branch manager edits their own branch while the center allows it, never another branch (the Server
//   Action refuses it), and is read-only again when the setting goes back off.
// - AC4: sales see only their own figures: no branch target, no colleagues, nowhere in the page.
// - Server Actions called directly (replayed from a real owner save) by sales, HR, teacher and accountant are
//   refused with a permission.denied audit entry and change nothing.
// - Two people editing the same target: the second save shows the conflict message.
// - Money input: negative, fractional and too-large figures are refused on the screen and by the Server Action.
// Stateful tests use months the seed leaves empty (one each, so parallel tests never meet) and run once (desktop).
const A = SEED.A;
const [A1, A2] = A.branches;
const SALES = seedUser(A, "sales");
const BM = seedUser(A, "branch_manager");
const M_BM = "2027-10";
const M_ACTIONS = "2027-11";
const M_STALE = "2027-12";
const M_VALID = "2028-02";
const M_SALES = { phone: "2027-06", desktop: "2027-07" };
const SETTING = "sales.targets_branch_manager_edit";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const SAVED = "Đã lưu chỉ tiêu.";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const url = (baseURL: string | undefined, query = "") =>
  centerUrl(baseURL, CENTER_A.label, `/staff/commission/targets${query}`);
const row = (page: Page, personId: string) =>
  page.locator(`[data-testid="target-row"][data-person="${personId}"]`);

// Each fixture month and the setting belong to exactly one project: desktop owns everything but the phone's
// own sales month, which only the phone project cleans (the projects run in parallel).
let releaseFixtures: (() => Promise<void>) | undefined;
test.beforeAll(async ({}, info) => {
  test.setTimeout(300_000);
  // One run per project at a time, also across --repeat-each copies running in other workers.
  releaseFixtures = await holdFixtureLock(
    isDesktop(info) ? 150161 : 150162,
  );
});
test.afterAll(async ({}, info) => {
  try {
    await cleanFixtures(info);
  } finally {
    await releaseFixtures?.();
  }
});
async function cleanFixtures(info: TestInfo) {
  if (isDesktop(info)) {
    await withTargetSettingLock("exclusive", () =>
      clearSettings(A, [SETTING]),
    );
    for (const m of [M_BM, M_ACTIONS, M_STALE, M_VALID, M_SALES.desktop])
      await deleteSalesTargetsOf(A, m);
  } else {
    await deleteSalesTargetsOf(A, M_SALES.phone);
  }
}

// ----- Server Actions called directly ---------------------------------------------------------------------

type ActionIds = { set: string; clear: string; contentType: string };
let captured: ActionIds | undefined;

/** Captures the ids of the two Server Actions from a real owner save and clear (cached per worker). */
async function captureActions(
  browser: Browser,
  baseURL: string | undefined,
  viewport: { width: number; height: number },
): Promise<ActionIds> {
  if (captured) return captured;
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await deleteSalesTargetsOf(A, M_ACTIONS);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${M_ACTIONS}&branchId=${A2.id}`));
  const person = row(page, SALES.id);
  await person.getByTestId("target-revenue-input").fill("1.000.000");
  const sentSet = page.waitForRequest(
    (r) => r.method() === "POST" && !!r.headers()["next-action"],
  );
  await person.getByTestId("target-save").click();
  const set = await sentSet;
  await expect(page.getByText(SAVED)).toBeVisible();
  const sentClear = page.waitForRequest(
    (r) =>
      r.method() === "POST" &&
      !!r.headers()["next-action"] &&
      r.headers()["next-action"] !== set.headers()["next-action"],
  );
  await person.getByTestId("target-clear").click();
  const clear = await sentClear;
  await expect(page.getByText("Đã xóa chỉ tiêu.")).toBeVisible();
  await context.close();
  await deleteSalesTargetsOf(A, M_ACTIONS);
  captured = {
    set: set.headers()["next-action"]!,
    clear: clear.headers()["next-action"]!,
    contentType: set.headers()["content-type"] ?? "text/plain;charset=UTF-8",
  };
  return captured;
}

/** Calls a Server Action of the page as the signed-in user of `page`, with `input` as its argument; returns the answer text. */
async function callAction(
  page: Page,
  baseURL: string | undefined,
  ids: ActionIds,
  which: "set" | "clear",
  input: unknown,
  userAgent: string,
): Promise<string> {
  const cookie = (await page.context().cookies())
    .filter((c) => c.name === SESSION_COOKIE)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const target = url(baseURL);
  const res = await page.request.fetch(
    target.replace(/^https?:\/\/[^/]+/, new URL(baseURL!).origin),
    {
      method: "POST",
      headers: {
        host: new URL(target).host,
        cookie,
        "user-agent": userAgent,
        "next-action": ids[which],
        "content-type": ids.contentType,
        accept: "text/x-component",
      },
      data: JSON.stringify([input]),
    },
  );
  return res.text();
}

const setInput = (o: Record<string, unknown> = {}) => ({
  branchId: A2.id,
  month: M_ACTIONS,
  salesUserId: SALES.id,
  revenueTargetVnd: 5_000_000,
  enrolmentTarget: 2,
  version: null,
  ...o,
});
const clearInput = (o: Record<string, unknown> = {}) => ({
  branchId: A2.id,
  month: M_ACTIONS,
  salesUserId: SALES.id,
  version: 1,
  ...o,
});

// ----- AC3: branch manager with the setting on -------------------------------------------------------------

test("AC3: a branch manager edits their own branch while the center allows it, never another branch, and is read-only again when it goes off", async ({
  page,
  baseURL,
  browser,
}, info) => {
  test.skip(!isDesktop(info), "stateful flow: runs once (desktop project)");
  test.setTimeout(180_000);
  const ids = await captureActions(browser, baseURL, page.viewportSize()!);
  await deleteSalesTargetsOf(A, M_BM);
  await withTargetSettingLock("exclusive", async () => {
    try {
      await putSetting(A, SETTING, true);
      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(url(baseURL, `?month=${M_BM}`));
      await expect(page.getByTestId("targets-branch")).toHaveCount(1);
      await expect(page.getByTestId("targets-branch")).toHaveAttribute(
        "data-branch",
        A1.id,
      );
      await expect(page.getByTestId("target-readonly-note")).toHaveCount(0);
      // The manager is listed as a person of their own branch, with inputs; so is the branch total.
      const own = row(page, BM.id);
      await expect(own.getByTestId("target-revenue-input")).toBeVisible();
      await expect(
        page.getByTestId("branch-total").getByTestId("target-revenue-input"),
      ).toBeVisible();
      await own.getByTestId("target-revenue-input").fill("15.000.000");
      await own.getByTestId("target-enrolment-input").fill("3");
      await own.getByTestId("target-save").click();
      await expect(page.getByText(SAVED)).toBeVisible();
      const saved = await salesTargetRowsOf(A, A1.id, M_BM);
      expect(
        saved.map((r) => [
          r.sales_user_id,
          r.revenue_target_vnd,
          r.enrolment_target,
        ]),
      ).toEqual([[BM.id, "15000000", 3]]);
      expect(await salesTargetAuditActions(A, A1.id, M_BM)).toEqual([
        "sales_target.set",
      ]);

      // Another branch: the page refuses the filter and the Server Action refuses the write.
      await page.goto(url(baseURL, `?month=${M_BM}&branchId=${A2.id}`));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      const ua = auditMarker();
      const answer = await callAction(
        page,
        baseURL,
        ids,
        "set",
        setInput({ month: M_BM }),
        ua,
      );
      expect(answer).toContain("auth.forbidden");
      expect(answer).not.toContain('"created"');
      expect(await salesTargetRowsOf(A, A2.id, M_BM)).toEqual([]);
      const denied = await deniedEntriesTagged(A, BM.id, ua);
      expect(denied.length).toBeGreaterThanOrEqual(1);
      expect(denied[0]!.entity_type).toBe("branch");
      expect(denied[0]!.branch_id).toBe(A2.id);

      // Setting off again: read-only on the screen, and the action refuses even their own branch.
      await clearSettings(A, [SETTING]);
      await page.goto(url(baseURL, `?month=${M_BM}`));
      await expect(page.getByTestId("target-readonly-note")).toBeVisible();
      await expect(page.getByTestId("target-revenue-input")).toHaveCount(0);
      const ua2 = auditMarker();
      const answer2 = await callAction(
        page,
        baseURL,
        ids,
        "set",
        setInput({
          branchId: A1.id,
          month: M_BM,
          salesUserId: BM.id,
          version: saved[0]!.version,
        }),
        ua2,
      );
      expect(answer2).toContain("auth.forbidden");
      const answer3 = await callAction(
        page,
        baseURL,
        ids,
        "clear",
        clearInput({
          branchId: A1.id,
          month: M_BM,
          salesUserId: BM.id,
          version: saved[0]!.version,
        }),
        ua2,
      );
      expect(answer3).toContain("auth.forbidden");
      expect((await deniedEntriesTagged(A, BM.id, ua2)).length).toBe(2);
      const after = await salesTargetRowsOf(A, A1.id, M_BM);
      expect(after.map((r) => [r.revenue_target_vnd, r.version])).toEqual([
        ["15000000", saved[0]!.version],
      ]);
    } finally {
      await clearSettings(A, [SETTING]);
    }
  });
});

// ----- AC4: sales see only their own figures ----------------------------------------------------------------

test("AC4: sales see no branch target and no colleague's figures anywhere on the page", async ({
  page,
  baseURL,
}, info) => {
  const month = isDesktop(info) ? M_SALES.desktop : M_SALES.phone;
  await deleteSalesTargetsOf(A, month);
  // Distinctive figures: the salesperson's own, the branch targets of both branches, and the branch manager's.
  await insertSalesTargetFixture(A, {
    branchId: A2.id,
    month,
    personId: SALES.id,
    revenueVnd: 31_000_000,
    enrolments: 7,
  });
  await insertSalesTargetFixture(A, {
    branchId: A2.id,
    month,
    personId: null,
    revenueVnd: 777_000_000,
    enrolments: 77,
  });
  await insertSalesTargetFixture(A, {
    branchId: A1.id,
    month,
    personId: null,
    revenueVnd: 888_000_000,
    enrolments: 88,
  });
  await insertSalesTargetFixture(A, {
    branchId: A1.id,
    month,
    personId: BM.id,
    revenueVnd: 123_000_000,
    enrolments: 12,
  });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  for (const query of [
    `?month=${month}`,
    `?month=${month}&branchId=${A2.id}`,
  ]) {
    await page.goto(url(baseURL, query));
    await expect(
      page.getByRole("heading", { name: "Chỉ tiêu của tôi", level: 1 }),
    ).toBeVisible();
    await expect(page.getByTestId("target-row")).toHaveCount(1);
    await expect(row(page, SALES.id)).toContainText(/31\.000\.000/);
    await expect(row(page, SALES.id)).toContainText(/7 ghi danh/);
    await expect(page.getByTestId("branch-total")).toHaveCount(0);
    await expect(page.getByTestId("targets-branch")).toHaveCount(1);
    await expect(page.getByTestId("targets-branch")).toHaveAttribute(
      "data-branch",
      A2.id,
    );
    // Neither the visible text nor the page's own data (what the server sent) holds the others' figures or names.
    const visible = await page.locator("body").innerText();
    const sent = await page.content();
    for (const hidden of [
      "777.000.000",
      "888.000.000",
      "123.000.000",
      "777000000",
      "888000000",
      "123000000",
      BM.fullName,
      seedUser(A, "owner").fullName,
      A1.name,
    ]) {
      expect(visible, `visible text must not show ${hidden}`).not.toContain(
        hidden,
      );
      expect(sent, `page data must not hold ${hidden}`).not.toContain(hidden);
    }
    await expect(
      page.getByText(/Chỉ tiêu chi nhánh|Tổng nhân viên/),
    ).toHaveCount(0);
  }
  // The branch they do not work at is refused, not shown empty.
  await page.goto(url(baseURL, `?month=${month}&branchId=${A1.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  expect(await page.locator("body").innerText()).not.toContain("888.000.000");
  await deleteSalesTargetsOf(A, month);
});

// ----- Server Actions called directly by roles that may not set targets --------------------------------------

for (const role of ["sales", "hr", "teacher", "accountant"] as const) {
  test(`${role}: calling the set and clear Server Actions directly is refused, audited, and changes nothing`, async ({
    page,
    baseURL,
    browser,
  }, info) => {
    test.skip(
      !isDesktop(info),
      "Server Actions do not depend on the width: runs once (desktop project)",
    );
    test.setTimeout(120_000);
    const ids = await captureActions(browser, baseURL, page.viewportSize()!);
    await deleteSalesTargetsOf(A, M_ACTIONS);
    await insertSalesTargetFixture(A, {
      branchId: A2.id,
      month: M_ACTIONS,
      personId: SALES.id,
      revenueVnd: 9_000_000,
      enrolments: 3,
    });
    await signIn(page, baseURL, CENTER_A.label, role);
    const user = seedUser(A, role);
    const ua = auditMarker();
    const before = await salesTargetRowsOf(A, A2.id, M_ACTIONS);
    expect(before).toHaveLength(1);
    const version = before[0]!.version;
    // Change the figure, create another person's row, and delete the existing row.
    const answers = [
      await callAction(
        page,
        baseURL,
        ids,
        "set",
        setInput({ salesUserId: SALES.id, revenueTargetVnd: 1, version }),
        ua,
      ),
      await callAction(
        page,
        baseURL,
        ids,
        "set",
        setInput({
          branchId: A2.id,
          salesUserId: null,
          revenueTargetVnd: 1,
          enrolmentTarget: null,
          version: null,
        }),
        ua,
      ),
      await callAction(
        page,
        baseURL,
        ids,
        "clear",
        clearInput({ version }),
        ua,
      ),
    ];
    for (const answer of answers) expect(answer).toContain("auth.forbidden");
    const denied = await deniedEntriesTagged(A, user.id, ua);
    expect(denied).toHaveLength(3);
    for (const d of denied) {
      expect(d.actor_user_id).toBe(user.id);
      expect(d.entity_type).toBe("branch");
      expect(d.branch_id).toBe(A2.id);
    }
    const after = await salesTargetRowsOf(A, A2.id, M_ACTIONS);
    expect(
      after.map((r) => [
        r.sales_user_id,
        r.revenue_target_vnd,
        r.enrolment_target,
        r.version,
      ]),
    ).toEqual([[SALES.id, "9000000", 3, version]]);
    // Nothing was written to the audit log for the month.
    expect(await salesTargetAuditActions(A, A2.id, M_ACTIONS)).toEqual([]);
    await deleteSalesTargetsOf(A, M_ACTIONS);
  });
}

// ----- Two people editing the same target --------------------------------------------------------------------

test("a target changed by someone else meanwhile: saving, clearing or creating shows the conflict message with the latest figures", async ({
  page,
  baseURL,
}, info) => {
  test.skip(!isDesktop(info), "stateful flow: runs once (desktop project)");
  test.setTimeout(120_000);
  const conflict = /Chỉ tiêu vừa được người khác thay đổi/;
  await deleteSalesTargetsOf(A, M_STALE);
  await insertSalesTargetFixture(A, {
    branchId: A2.id,
    month: M_STALE,
    personId: SALES.id,
    revenueVnd: 10_000_000,
    enrolments: 2,
  });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${M_STALE}&branchId=${A2.id}`));
  const person = row(page, SALES.id);
  await expect(person.getByTestId("target-revenue-input")).toHaveValue(
    "10.000.000",
  );

  // Update: another user changed the row after the page loaded.
  await changeSalesTargetBehindTheScreen(
    A,
    A2.id,
    M_STALE,
    SALES.id,
    11_000_000,
  );
  await person.getByTestId("target-revenue-input").fill("12.000.000");
  await person.getByTestId("target-save").click();
  await expect(page.getByText(conflict)).toBeVisible();
  await expect(person.getByTestId("target-revenue-input")).toHaveValue(
    "11.000.000",
  );
  let stored = await salesTargetRowsOf(A, A2.id, M_STALE);
  expect(stored.map((r) => [r.revenue_target_vnd, r.version])).toEqual([
    ["11000000", 2],
  ]);

  // Clear: the same, on a row that changed again.
  await changeSalesTargetBehindTheScreen(
    A,
    A2.id,
    M_STALE,
    SALES.id,
    13_000_000,
  );
  await person.getByTestId("target-clear").click();
  await expect(page.getByText(conflict)).toBeVisible();
  await expect(person.getByTestId("target-revenue-input")).toHaveValue(
    "13.000.000",
  );
  stored = await salesTargetRowsOf(A, A2.id, M_STALE);
  expect(stored.map((r) => [r.revenue_target_vnd, r.version])).toEqual([
    ["13000000", 3],
  ]);

  // Create: the branch row did not exist on the page but was created meanwhile.
  const total = page.getByTestId("branch-total");
  await expect(total.getByTestId("target-revenue-input")).toHaveValue("");
  await insertSalesTargetFixture(A, {
    branchId: A2.id,
    month: M_STALE,
    personId: null,
    revenueVnd: 40_000_000,
    enrolments: null,
  });
  await total.getByTestId("target-revenue-input").fill("50.000.000");
  await total.getByRole("button", { name: "Đặt chỉ tiêu chi nhánh" }).click();
  await expect(page.getByText(conflict)).toBeVisible();
  await expect(total.getByTestId("target-revenue-input")).toHaveValue(
    "40.000.000",
  );
  stored = await salesTargetRowsOf(A, A2.id, M_STALE);
  expect(stored.find((r) => r.sales_user_id === null)?.revenue_target_vnd).toBe(
    "40000000",
  );
  // Neither conflict wrote an audit entry.
  expect(await salesTargetAuditActions(A, A2.id, M_STALE)).toEqual([]);
});

// ----- Money input ------------------------------------------------------------------------------------------

test("money input: negative, fractional and too-large figures are refused on the screen and by the Server Action", async ({
  page,
  baseURL,
  browser,
}, info) => {
  test.skip(!isDesktop(info), "stateful flow: runs once (desktop project)");
  test.setTimeout(150_000);
  const ids = await captureActions(browser, baseURL, page.viewportSize()!);
  await deleteSalesTargetsOf(A, M_VALID);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${M_VALID}&branchId=${A2.id}`));
  const person = row(page, SALES.id);
  const revenue = person.getByTestId("target-revenue-input");
  const enrolment = person.getByTestId("target-enrolment-input");
  const save = person.getByTestId("target-save");
  await expect(save).toBeDisabled();

  for (const bad of [
    "-5.000",
    "-1",
    "12,5",
    "1.5",
    "1e6",
    "abc",
    "1.000.000.000.000",
    "9999999999999999999",
  ]) {
    await revenue.fill(bad);
    await expect(
      person.getByTestId("target-input-error"),
      `revenue "${bad}"`,
    ).toBeVisible();
    await expect(save, `revenue "${bad}"`).toBeDisabled();
  }
  await revenue.fill("");
  for (const bad of ["-1", "2,5", "100.001", "100001"]) {
    await enrolment.fill(bad);
    await expect(
      person.getByTestId("target-input-error"),
      `enrolments "${bad}"`,
    ).toBeVisible();
    await expect(save, `enrolments "${bad}"`).toBeDisabled();
  }
  // Nothing was sent: no row yet.
  expect(await salesTargetRowsOf(A, A2.id, M_VALID)).toEqual([]);

  // The largest allowed figures are accepted as typed (grouped with dots) and stored exactly.
  await revenue.fill("999.999.999.999");
  await enrolment.fill("100.000");
  await expect(person.getByTestId("target-input-error")).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText(SAVED)).toBeVisible();
  const stored = await salesTargetRowsOf(A, A2.id, M_VALID);
  expect(stored.map((r) => [r.revenue_target_vnd, r.enrolment_target])).toEqual(
    [["999999999999", 100000]],
  );
  await row(page, SALES.id).getByTestId("target-clear").click();
  await expect(page.getByText("Đã xóa chỉ tiêu.")).toBeVisible();
  expect(await salesTargetRowsOf(A, A2.id, M_VALID)).toEqual([]);

  // The Server Action refuses the same values when the screen is bypassed (owner session).
  const range = "sales_target.figure_out_of_range";
  const cases: [string, Record<string, unknown>, string][] = [
    ["negative revenue", { revenueTargetVnd: -1 }, range],
    ["fractional revenue", { revenueTargetVnd: 12.5 }, range],
    ["revenue over the cap", { revenueTargetVnd: 1_000_000_000_000 }, range],
    ["negative enrolments", { enrolmentTarget: -1 }, range],
    ["fractional enrolments", { enrolmentTarget: 2.5 }, range],
    ["enrolments over the cap", { enrolmentTarget: 100_001 }, range],
    [
      "no figure at all",
      { revenueTargetVnd: null, enrolmentTarget: null },
      "sales_target.figures_required",
    ],
    ["revenue as text", { revenueTargetVnd: "5000000" }, "validation.invalid"],
    [
      "month before 2020",
      { month: "2019-12", revenueTargetVnd: 1 },
      "sales_target.month_invalid",
    ],
    [
      "month too far ahead",
      { month: "2031-01", revenueTargetVnd: 1 },
      "sales_target.month_invalid",
    ],
    ["unknown field", { updatedBy: SALES.id }, "validation.invalid"],
  ];
  for (const [label, override, code] of cases) {
    const answer = await callAction(
      page,
      baseURL,
      ids,
      "set",
      setInput({ month: M_VALID, ...override }),
      auditMarker(),
    );
    expect(answer, label).toContain(code);
    expect(answer, label).not.toContain('"created"');
  }
  expect(await salesTargetRowsOf(A, A2.id, M_VALID)).toEqual([]);
  // A valid call through the same path works (the refusals above are about the values, not the replay).
  const ok = await callAction(
    page,
    baseURL,
    ids,
    "set",
    setInput({ month: M_VALID, revenueTargetVnd: 0, enrolmentTarget: null }),
    auditMarker(),
  );
  expect(ok).toContain('"created"');
  expect(
    (await salesTargetRowsOf(A, A2.id, M_VALID)).map(
      (r) => r.revenue_target_vnd,
    ),
  ).toEqual(["0"]);
});
