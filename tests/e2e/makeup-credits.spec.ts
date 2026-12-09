import { expect, test, type Page } from "@playwright/test";
import { addDays, toLocal } from "../../src/features/classes/plan";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendanceOf,
  clearSettings,
  deleteRosterFixture,
  insertAttendance,
  insertMakeupException,
  insertTimetableFixture,
  makeupCreditsOf,
  putSetting,
  SEED,
  syncMakeupMarks,
  withMakeupSettingLock,
  type RosterFixture,
} from "./db";
import { signIn } from "./sign-in";

// Make-up credits from attendance (issue #125) on the seeded fake center A, at 375 px and 1280 px.
// Each test has its own fixture class (teacher 1) removed afterwards, with its credits, withheld
// decisions and audit entries.
// - AC1/AC5: the teacher saves a student excused: one "Chưa dùng" credit with its expiry on the
//   profile; the teacher cannot see the list. Correcting the mark to present cancels the credit.
// - AC2: limit reached / setting off: no credit and the profile says why.
// - AC4: a branch manager grants an exception for a plain absence (reason required, one per absence).
// - AC6: sales and the accountant see the credits of their branch, never the exception reason; HR
//   and teachers get 403; another branch's student is not found.
// Tenant settings are tenant-wide and the two projects run in parallel: tests that change them
// hold the exclusive make-up lock, all others the shared one (they rely on the defaults).
const VN = "Asia/Ho_Chi_Minh";
const A = SEED.A;
const [B1, B2] = A.branches;
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;
const FORBIDDEN = "Bạn không có quyền xem trang này";
const NAMES = ["Học Viên Học Bù An (Mẫu)", "Học Viên Học Bù Bình (Mẫu)", "Học Viên Học Bù Chi (Mẫu)"];
const SETTINGS = ["makeup.credit_for_excused", "makeup.credit_valid_days", "makeup.max_credits_held"];

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteRosterFixture(A, f);
});

/** A fixture class at `branchId` whose sessions started `minutesAgo` minutes ago (one per entry). */
async function fixture(label: string, minutesAgo: number[], branchId = B1.id) {
  const now = new Date();
  const sessions = minutesAgo.map((m) => {
    const startsAt = new Date(now.getTime() - m * 60_000);
    return { startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) };
  });
  const f = await insertTimetableFixture(A, {
    code: `E2E-MK-${label}-${Date.now().toString(36)}`.slice(0, 30),
    branchId,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(todayIn(VN, now), -7),
    names: NAMES,
    sessions,
  });
  fixtures.push(f);
  return { ...f, startsAt: sessions[0].startsAt, missedOn: toLocal(sessions[0].startsAt, VN).date };
}

const profile = (baseURL: string | undefined, studentId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}`);
const section = (page: Page) => page.getByTestId("profile-makeup-credits");
const row = (page: Page, name: string) => page.locator("[data-student-id]").filter({ hasText: name });
const mark = (page: Page, name: string, label: string) => row(page, name).getByRole("radio", { name: label, exact: true });

async function noOverflow(page: Page) {
  const over = await page.evaluate(() => ({
    by: document.documentElement.scrollWidth - window.innerWidth,
    wide: [...document.querySelectorAll("body *")]
      .filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1)
      .slice(0, 4)
      .map((e) => `${e.tagName}[${e.getAttribute("data-testid") ?? e.getAttribute("data-slot") ?? e.getAttribute("role") ?? ""}]`),
  }));
  expect(over.by, `wider than the screen: ${over.wide.join(" ")}`).toBeLessThanOrEqual(0);
}

/** The teacher opens the sheet of a session, marks everyone present, applies `changes` (name -> label) and saves. */
async function teacherSaves(page: Page, baseURL: string | undefined, sessionId: string, changes: Record<string, string>, firstSave = true) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/attendance`));
  await expect(page.locator("[data-student-id]")).toHaveCount(3);
  if (firstSave) {
    await page.getByTestId("attendance-mark-all").click();
    await expect(page.locator("[data-unmarked]")).toHaveCount(0);
  }
  for (const [name, label] of Object.entries(changes)) {
    await mark(page, name, label).click();
    await expect(mark(page, name, label)).toHaveAttribute("aria-checked", "true");
  }
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
}

const statusOf = async (studentId: string) => (await makeupCreditsOf(A, studentId)).map((c) => c.status);

test("the teacher saves a student excused: one available credit with its expiry; the teacher sees no credit list", async ({ page, baseURL }) => {
  await withMakeupSettingLock("exclusive", async () => {
    await putSetting(A, "makeup.credit_valid_days", 30);
    try {
      const f = await fixture("X", [20]);
      const [an, binh] = f.students;
      await signIn(page, baseURL, CENTER_A.label, "teacher");
      await teacherSaves(page, baseURL, f.sessionIds[0], { [an.fullName]: "Vắng có phép" });
      // The sheet and the save show nothing about credits.
      await expect(page.getByText(/lượt học bù/i)).toHaveCount(0);
      expect((await attendanceOf(A, f.sessionIds[0])).get(an.id)?.status).toBe("excused");
      const credits = await makeupCreditsOf(A, an.id);
      expect(credits).toHaveLength(1);
      expect(credits[0]).toMatchObject({ status: "available", kind: "excused" });
      expect(await makeupCreditsOf(A, binh.id)).toHaveLength(0);

      // The teacher has no access to the profile, hence no credit list.
      await page.goto(profile(baseURL, an.id));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(page.getByText("Chưa dùng")).toHaveCount(0);
      await page.context().clearCookies();

      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(profile(baseURL, an.id));
      const s = section(page);
      await expect(s.getByRole("heading", { name: "Lượt học bù", exact: true })).toBeVisible();
      await expect(s.getByTestId("makeup-credit")).toHaveCount(1);
      await expect(s.getByTestId("makeup-status")).toHaveText("Chưa dùng");
      await expect(s.getByTestId("makeup-credit")).toContainText("Vắng có phép");
      await expect(s.getByTestId("makeup-expiry")).toHaveText(`Dùng đến hết ${formatDate(addDays(f.missedOn, 30))}`);
      await expect(s.getByTestId("makeup-credit")).toContainText(`Vắng ngày ${formatDate(f.missedOn)}`);
      // An unused credit does not reduce the sessions left; the held count is shown.
      await expect(s.getByTestId("makeup-held")).toContainText("đang giữ 1 lượt chưa dùng");
      await expect(s.getByTestId("makeup-withheld")).toHaveCount(0);
      await noOverflow(page);
      // The student without a credit has the empty state.
      await page.goto(profile(baseURL, binh.id));
      await expect(section(page).getByTestId("makeup-empty")).toHaveText("Học viên chưa có lượt học bù nào.");
      await noOverflow(page);
    } finally {
      await clearSettings(A, SETTINGS);
    }
  });
});

test("correcting an excused mark to present cancels the unused credit", async ({ page, baseURL }) => {
  await withMakeupSettingLock("shared", async () => {
    const f = await fixture("C", [20]);
    const an = f.students[0];
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    await teacherSaves(page, baseURL, f.sessionIds[0], { [an.fullName]: "Vắng có phép" });
    expect(await statusOf(an.id)).toEqual(["available"]);

    // Saved again with the mark corrected: the sheet re-reads and the credit is cancelled.
    await teacherSaves(page, baseURL, f.sessionIds[0], { [an.fullName]: "Có mặt" }, false);
    await expect.poll(() => statusOf(an.id)).toEqual(["cancelled"]);
    expect((await attendanceOf(A, f.sessionIds[0])).get(an.id)?.status).toBe("present");

    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, an.id));
    await expect(section(page).getByTestId("makeup-credit")).toHaveCount(1);
    await expect(section(page).getByTestId("makeup-credit")).toHaveAttribute("data-status", "cancelled");
    await expect(section(page).getByTestId("makeup-status")).toHaveText("Đã hủy");
    // A cancelled credit offers no expiry and is not counted as held.
    await expect(section(page).getByTestId("makeup-expiry")).toHaveCount(0);
    await expect(section(page).getByTestId("makeup-held")).toContainText("đang giữ 0 lượt chưa dùng");
    await noOverflow(page);
  });
});

test("limit reached: the second excused absence gets no credit and the profile says why", async ({ page, baseURL }) => {
  await withMakeupSettingLock("exclusive", async () => {
    await putSetting(A, "makeup.max_credits_held", 1);
    try {
      // Session 1 is the older one (started 3 hours ago), session 2 started 20 minutes ago.
      const f = await fixture("L", [20, 180]);
      const an = f.students[0];
      const [second, first] = f.sessionIds;
      await signIn(page, baseURL, CENTER_A.label, "teacher");
      await teacherSaves(page, baseURL, first, { [an.fullName]: "Vắng có phép" });
      await teacherSaves(page, baseURL, second, { [an.fullName]: "Vắng có phép" });
      const credits = await makeupCreditsOf(A, an.id);
      expect(credits).toHaveLength(1);
      expect(credits[0].missed_class_session_id).toBe(first);

      await page.context().clearCookies();
      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(profile(baseURL, an.id));
      const s = section(page);
      await expect(s.getByTestId("makeup-credit")).toHaveCount(1);
      await expect(s.getByTestId("makeup-held")).toContainText("đang giữ 1 trên 1 lượt chưa dùng");
      await expect(s.getByTestId("makeup-withheld-row")).toHaveCount(1);
      await expect(s.getByTestId("makeup-withheld")).toContainText("Vắng có phép nhưng chưa có lượt học bù");
      await expect(s.getByTestId("makeup-withheld-row")).toContainText("Đã giữ tối đa 1 lượt học bù");
      await noOverflow(page);
    } finally {
      await clearSettings(A, SETTINGS);
    }
  });
});

test("setting off: an excused absence gets no credit and the profile says why", async ({ page, baseURL }) => {
  await withMakeupSettingLock("exclusive", async () => {
    await putSetting(A, "makeup.credit_for_excused", false);
    try {
      const f = await fixture("O", [20]);
      const an = f.students[0];
      await signIn(page, baseURL, CENTER_A.label, "teacher");
      await teacherSaves(page, baseURL, f.sessionIds[0], { [an.fullName]: "Vắng có phép" });
      expect(await makeupCreditsOf(A, an.id)).toHaveLength(0);

      await page.context().clearCookies();
      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(profile(baseURL, an.id));
      const s = section(page);
      await expect(s.getByTestId("makeup-empty")).toBeVisible();
      await expect(s.getByTestId("makeup-credit")).toHaveCount(0);
      await expect(s.getByTestId("makeup-withheld-row")).toContainText("Trung tâm không cấp lượt học bù cho buổi vắng có phép");
      await noOverflow(page);
    } finally {
      await clearSettings(A, SETTINGS);
    }
  });
});

test("a branch manager grants an exception for a plain absence: a reason is required and a second grant is refused", async ({ page, browser, baseURL }) => {
  await withMakeupSettingLock("shared", async () => {
    const f = await fixture("E", [3 * 24 * 60]);
    const [an, binh] = f.students;
    await insertAttendance(A, f.sessionIds[0], [
      { studentId: an.id, status: "absent" },
      { studentId: binh.id, status: "present" },
    ]);
    // A plain absence earns no credit.
    expect(await makeupCreditsOf(A, an.id)).toHaveLength(0);

    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, an.id));
    const grant = page.getByTestId("makeup-grant");
    await expect(grant).toBeVisible();
    await expect(grant.getByRole("heading", { name: "Cấp lượt học bù ngoại lệ" })).toBeVisible();
    await expect(page.getByTestId("makeup-empty")).toBeVisible();

    // The same form open in a second window (to be refused later).
    const other = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    const page2 = await other.newPage();
    try {
      await signIn(page2, baseURL, CENTER_A.label, "branch_manager");
      await page2.goto(profile(baseURL, an.id));
      await expect(page2.getByTestId("makeup-grant-form")).toBeVisible();

      const pick = async (p: Page) => {
        await p.getByTestId("makeup-grant-mark").click();
        await p.getByRole("option").first().click();
      };
      // Validation: nothing chosen, then no reason.
      await grant.getByTestId("makeup-grant-submit").click();
      await expect(grant.getByText("Vui lòng chọn buổi vắng.")).toBeVisible();
      await expect(grant.getByText("Vui lòng nhập lý do cấp lượt học bù.")).toBeVisible();
      await pick(page);
      await grant.getByTestId("makeup-grant-reason").fill("   ");
      await grant.getByTestId("makeup-grant-submit").click();
      await expect(grant.getByText("Vui lòng nhập lý do cấp lượt học bù.")).toBeVisible();
      expect(await makeupCreditsOf(A, an.id)).toHaveLength(0);
      await noOverflow(page);

      await grant.getByTestId("makeup-grant-reason").fill("Học viên ốm có giấy bác sĩ (mẫu)");
      await grant.getByTestId("makeup-grant-submit").click();
      await expect(page.getByTestId("makeup-grant-done")).toHaveText("Đã cấp lượt học bù.");
      const credits = await makeupCreditsOf(A, an.id);
      expect(credits).toHaveLength(1);
      expect(credits[0]).toMatchObject({ kind: "exception", status: "available", exception_reason: "Học viên ốm có giấy bác sĩ (mẫu)" });
      const s = section(page);
      await expect(s.getByTestId("makeup-credit")).toHaveCount(1);
      await expect(s.getByTestId("makeup-status")).toHaveText("Chưa dùng");
      await expect(s.getByTestId("makeup-credit")).toContainText("Ngoại lệ");
      await expect(s.getByTestId("makeup-credit")).toContainText("Lý do: Học viên ốm có giấy bác sĩ (mẫu)");
      await expect(s.getByTestId("makeup-credit")).toContainText("Cấp bởi ");
      // Nothing left to grant on this page.
      await expect(page.getByTestId("makeup-grant-none")).toBeVisible();

      // The stale form in the other window: the absence now has a credit, a second grant is refused.
      await pick(page2);
      await page2.getByTestId("makeup-grant-reason").fill("Xin thêm một lượt (mẫu)");
      await page2.getByTestId("makeup-grant-submit").click();
      await expect(page2.getByTestId("makeup-grant-error")).toHaveText("Buổi vắng này đã có lượt học bù.");
      expect(await makeupCreditsOf(A, an.id)).toHaveLength(1);
      await noOverflow(page2);
    } finally {
      await other.close();
    }
  });
});

/** Branch 2 fixture: one excused credit (Chưa dùng) and one exception credit with a reason. */
async function creditsAtBranch2() {
  const f = await fixture("S", [2 * 24 * 60, 3 * 24 * 60], B2.id);
  const an = f.students[0];
  const [s1, s2] = f.sessionIds;
  await insertAttendance(A, s1, [{ studentId: an.id, status: "excused" }]);
  await insertAttendance(A, s2, [{ studentId: an.id, status: "absent" }]);
  expect(await syncMakeupMarks(A, s1, [an.id])).toMatchObject([{ outcome: "created" }]);
  await insertMakeupException(A, s2, an.id, "Lý do nội bộ của quản lý (mẫu)");
  return { f, an };
}

for (const role of ["sales", "accountant"] as const) {
  test(`${role} sees the credits of a student of their branch, without the exception reason or the grant form`, async ({ page, baseURL }) => {
    await withMakeupSettingLock("shared", async () => {
      const { an } = await creditsAtBranch2();
      await signIn(page, baseURL, CENTER_A.label, role);
      await page.goto(profile(baseURL, an.id));
      const s = section(page);
      await expect(s.getByRole("heading", { name: "Lượt học bù", exact: true })).toBeVisible();
      await expect(s.getByTestId("makeup-credit")).toHaveCount(2);
      await expect(s.getByTestId("makeup-status")).toHaveText(["Chưa dùng", "Chưa dùng"]);
      await expect(s.getByTestId("makeup-credit").filter({ hasText: "Ngoại lệ" })).toHaveCount(1);
      // The reason is for the owner and branch managers only.
      await expect(page.getByText("Lý do nội bộ của quản lý")).toHaveCount(0);
      await expect(page.getByText(/^Lý do:/)).toHaveCount(0);
      await expect(page.getByTestId("makeup-grant")).toHaveCount(0);
      await expect(page.getByTestId("makeup-grant-form")).toHaveCount(0);
      await noOverflow(page);
    });
  });
}

test("HR and teachers get 403 on the profile; another branch's student is not found", async ({ page, baseURL }) => {
  await withMakeupSettingLock("shared", async () => {
    const { an: atB2 } = await creditsAtBranch2();
    const b1 = await fixture("H", [2 * 24 * 60]);
    await insertAttendance(A, b1.sessionIds[0], [{ studentId: b1.students[0].id, status: "excused" }]);
    await syncMakeupMarks(A, b1.sessionIds[0], [b1.students[0].id]);
    const atB1 = b1.students[0];

    for (const role of ["hr", "teacher"]) {
      await signIn(page, baseURL, CENTER_A.label, role);
      await page.goto(profile(baseURL, atB1.id));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
      await expect(page.getByTestId("profile-makeup-credits")).toHaveCount(0);
      await expect(page.getByText("Chưa dùng")).toHaveCount(0);
      await expect(page.getByText(atB1.fullName)).toHaveCount(0);
      await page.context().clearCookies();
    }

    // Branch scoping: the branch 1 manager cannot reach the branch 2 student, the branch 2 sales cannot reach branch 1.
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, atB2.id));
    await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
    await expect(page.getByText("Chưa dùng")).toHaveCount(0);
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(profile(baseURL, atB1.id));
    await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
    await expect(page.getByText("Chưa dùng")).toHaveCount(0);
    // A student of another center is not found either.
    await page.goto(profile(baseURL, SEED.B.records.students[0].id));
    await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
  });
});
