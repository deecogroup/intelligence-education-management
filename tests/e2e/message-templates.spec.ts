import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  addGuardiansTo,
  auditEntriesOfEntity,
  deleteMessageLogRows,
  deleteScheduleFixture,
  findScheduleFixtures,
  insertScheduleFixture,
  insertWaitingMessages,
  messageDecisionOf,
  messageSettingOf,
  putMessageSetting,
  removeGuardiansOf,
  removeTemplateRevisions,
  SEED,
  seedUser,
  templateRevisionsOf,
  withMessageSettingsLock,
  type ScheduleFixture,
} from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";

// Settings → Messages and the approval queue (issue #130) on the seeded fake center A, at 375 px and
// 1280 px. The owner lists every type, edits a text (refused parameters, the limit, a new version, the Zalo id),
// switches a type to staff approval and goes back to the built-in text; a branch manager approves and discards
// waiting messages of their branch; accountant, HR, sales and teacher (and a branch manager, for the
// settings) get 403. The two projects run in parallel against one database: the settings edits run under
// an advisory lock, every project builds its own fake students and waiting messages, and only per-message
// buttons are used (never "all", which acts on every message the page shows, the other project's too).
// What the tests change is put back, with the audit entries they wrote (they would block the 0143
// rollback test). Screenshots (not committed) go to SHOTS_DIR when set.
test.use({ deviceScaleFactor: 2 });
const A = SEED.A;
const OWNER = seedUser(A, "owner");
const BM = seedUser(A, "branch_manager");
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const FORBIDDEN = "Bạn không có quyền xem trang này";
const SHOTS = process.env.SHOTS_DIR;
// A type with no seeded override and with both texts free to edit.
const TYPE = "makeup_reminder";

const localToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`, fullPage: true });
}

test.describe("owner: templates and sending modes", () => {
  test("lists every type, edits the texts as new versions, switches a type to staff approval and back to the built-in text", async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    await withMessageSettingsLock(async () => {
      const before = await messageSettingOf(A, TYPE);
      await removeTemplateRevisions(A, TYPE);
      try {
        await signIn(page, baseURL, CENTER_A.label, "owner");
        await page.goto(url(baseURL, "/staff/settings/messages"));
        await expect(page.getByRole("heading", { level: 1, name: "Mẫu tin nhắn và cách gửi" })).toBeVisible();

        // AC1 (list): every type as a compact row with its mode, switch and whether the text is built-in or edited;
        // texts, previews and limits are on the editor only.
        const cards = page.getByTestId("message-types").locator("> li");
        // 15 with FEATURE_ABSENCE_MESSAGES and FEATURE_ZALO_LINKING on (playwright.config.ts): the absence question (#136)
        // and the Zalo invitation (#137) are offered too.
        await expect(cards).toHaveCount(15);
        const card = page.getByTestId(`type-${TYPE}`);
        await expect(card.getByTestId("type-mode")).toBeVisible();
        await expect(card.getByTestId("type-enabled")).toBeVisible();
        await expect(card.getByTestId("type-source")).toHaveAttribute("data-source", "builtin");
        await expect(card.getByTestId("text-body")).toHaveCount(0);
        await expect(card.getByTestId("text-preview")).toHaveCount(0);
        // The seed's one edited SMS text is listed as the center's own.
        await expect(page.getByTestId("type-absent_notice").getByTestId("type-source")).toHaveAttribute("data-source", "override");
        expect(await noOverflow(page)).toBe(true);
        expect((await page.evaluate(() => document.documentElement.scrollHeight)) < 6000).toBe(true);
        await shot(page, "settings-list");

        // The editor of one type.
        await card.getByTestId(`edit-${TYPE}`).click();
        await expect(page).toHaveURL(url(baseURL, `/staff/settings/messages/${TYPE}`));
        await expect(page.getByTestId("type-title")).toHaveText("Nhắc buổi học bù");
        // AC1 (editor): the text in use, the parameters, a preview with fake data and the limits, for both channels.
        const zaloView = page.getByTestId("editor-zalo");
        await expect(zaloView.getByTestId("editor-body")).toHaveValue(/\{ten_hoc_vien\}/);
        await expect(zaloView.getByTestId("editor-preview")).toContainText("Lê Thu Hà (Mẫu)");
        expect(await zaloView.getByTestId("editor-preview").innerText()).not.toContain("{");
        await expect(zaloView.getByTestId("param-ten_lop")).toBeVisible();
        await expect(zaloView.getByTestId("editor-length")).toContainText("ký tự");
        await expect(page.getByTestId("editor-sms").getByTestId("editor-length")).toContainText("tin SMS");
        await expect(zaloView.getByTestId("editor-source")).toHaveAttribute("data-source", "builtin");
        const sms = page.getByTestId("editor-sms");
        const zalo = page.getByTestId("editor-zalo");

        // AC2: an unknown parameter is refused with its name, the length is shown live, and nothing is saved.
        await sms.getByTestId("editor-body").fill("Nhắc học bù {ten_hoc_vien} {so_tien}");
        await expect(sms.getByTestId("editor-error")).toContainText("{so_tien}");
        await expect(sms.getByTestId("editor-save")).toBeDisabled();
        await sms.getByTestId("editor-body").fill("Nhắc học bù {ten_hoc_vien");
        await expect(sms.getByTestId("editor-error")).toContainText("dấu ngoặc nhọn");
        await sms.getByTestId("editor-body").fill("a".repeat(300));
        await expect(sms.getByTestId("editor-length")).toHaveAttribute("data-over", "true");
        await expect(sms.getByTestId("editor-error")).toContainText("quá dài");
        await expect(sms.getByTestId("editor-save")).toBeDisabled();
        // The link is not offered for SMS.
        await expect(page.getByTestId("editor-sms").getByTestId("param-lien_ket")).toHaveCount(0);

        // A parameter is inserted from the list; save makes version 1.
        await sms.getByTestId("editor-body").fill("Nhắc học bù (thử): ");
        await sms.getByTestId("param-ten_hoc_vien").click();
        await expect(sms.getByTestId("editor-body")).toHaveValue("Nhắc học bù (thử): {ten_hoc_vien}");
        await expect(sms.getByTestId("editor-preview")).toContainText("Nhắc học bù (thử): Lê Thu Hà (Mẫu)");
        await expect(sms.getByTestId("editor-length")).toHaveAttribute("data-over", "false");
        await shot(page, "settings-editor");
        await sms.getByTestId("editor-save").click();
        await expect(page.getByText("Đã lưu phiên bản 1.")).toBeVisible();
        await expect(sms.getByTestId("editor-source")).toHaveAttribute("data-source", "override");
        await expect(zalo.getByTestId("editor-source")).toHaveAttribute("data-source", "builtin");

        // Zalo: the owner enters the template id with the text; changing the text again clears the id unless a new one comes.
        const builtinZalo = await zalo.getByTestId("editor-body").inputValue();
        await zalo.getByTestId("editor-body").fill(`${builtinZalo}\nCảm ơn quý phụ huynh.`);
        await zalo.getByTestId("editor-zalo-id").fill("zns_e2e_1");
        await zalo.getByTestId("editor-save").click();
        // Versions count per type and channel: this is the first Zalo version.
        await expect(zalo.getByTestId("editor-source")).toContainText("phiên bản 1");
        await expect(zalo.getByTestId("editor-zalo-id")).toHaveValue("zns_e2e_1");
        await zalo.getByTestId("editor-body").fill(`${builtinZalo}\nCảm ơn quý phụ huynh nhiều.`);
        await expect(zalo.getByTestId("editor-zalo-id-clears")).toBeVisible();
        await zalo.getByTestId("editor-save").click();
        await expect(zalo.getByTestId("editor-source")).toContainText("phiên bản 2");
        await expect(zalo.getByTestId("editor-zalo-id")).toHaveValue("");

        const stored = await templateRevisionsOf(A, TYPE);
        expect(stored.map((r) => [r.channel, r.revision, r.active, r.zalo_template_id])).toEqual([
          ["zalo", 2, true, null],
          ["sms", 1, true, null],
          ["zalo", 1, false, "zns_e2e_1"],
        ]);
        expect(stored.every((r) => r.created_by === OWNER.id)).toBe(true);
        expect(stored.find((r) => r.channel === "sms")!.body).toBe("Nhắc học bù (thử): {ten_hoc_vien}");

        // The history lists the versions; the list shows the text as edited.
        await expect(page.getByTestId("history-row")).toHaveCount(3);
        await page.goto(url(baseURL, "/staff/settings/messages"));
        await expect(page.getByTestId(`type-${TYPE}`).getByTestId("type-source")).toHaveAttribute("data-source", "override");

        // AC3: staff approval, saved with the version loaded; the list shows it.
        await page.goto(url(baseURL, `/staff/settings/messages/${TYPE}`));
        await page.getByTestId("setting-mode").selectOption("staff_approval");
        await page.getByTestId("setting-save").click();
        await expect(page.getByText("Đã lưu cách gửi.")).toBeVisible();
        const setting = await messageSettingOf(A, TYPE);
        expect(setting).toMatchObject({ sending_mode: "staff_approval", enabled: true });
        await page.goto(url(baseURL, "/staff/settings/messages"));
        await expect(page.getByTestId(`type-${TYPE}`).getByTestId("type-mode")).toHaveText("Cần duyệt");
        // And switched off, in the editor.
        await page.goto(url(baseURL, `/staff/settings/messages/${TYPE}`));
        const form = page.getByTestId(`setting-form-${TYPE}`);
        await form.getByTestId("setting-enabled").uncheck();
        await form.getByTestId("setting-save").click();
        await expect(page.getByText("Đã lưu cách gửi.")).toBeVisible();
        await page.goto(url(baseURL, "/staff/settings/messages"));
        await expect(page.getByTestId(`type-${TYPE}`).getByTestId("type-enabled")).toHaveText("Tắt");
        expect(await messageSettingOf(A, TYPE)).toMatchObject({ sending_mode: "staff_approval", enabled: false });

        // Back to the built-in text, with a confirmation.
        await page.goto(url(baseURL, `/staff/settings/messages/${TYPE}`));
        await page.getByTestId("editor-sms").getByTestId("editor-reset").click();
        await page.getByTestId("editor-reset-confirm").click();
        await expect(page.getByText("Đã quay về mẫu có sẵn.")).toBeVisible();
        await expect(page.getByTestId("editor-sms").getByTestId("editor-source")).toHaveAttribute("data-source", "builtin");
        expect((await templateRevisionsOf(A, TYPE)).find((r) => r.channel === "sms")!.active).toBe(false);
        expect(await noOverflow(page)).toBe(true);
        const saved = await auditEntriesOfEntity(A, "message_setting.changed", TYPE);
        expect(saved.at(-1)?.data).toMatchObject({ type: TYPE, oldMode: "staff_approval", newMode: "staff_approval", oldEnabled: true, newEnabled: false });
      } finally {
        await removeTemplateRevisions(A, TYPE);
        await putMessageSetting(A, TYPE, before);
      }
    });
  });
});

test.describe("branch manager: the approval queue", () => {
  type Fix = { sf: ScheduleFixture; phone: string };
  let b1: Fix, b2: Fix;
  let w: { approve: string; discard: string; detail: string; other: string };
  let tag = "";

  async function build(code: string, name: string, branchId: string): Promise<Fix> {
    const sf = await insertScheduleFixture(A, { code, fullName: name, branchId, courseId: COURSE.id, startDate: localToday(), priceVnd: 1_000_000 });
    const phone = uniqueFakePhone();
    await addGuardiansTo(A, sf.studentId, [{ fullName: `Phụ Huynh ${name}`, phone, relationship: "mother", isPrimary: true }]);
    return { sf, phone };
  }
  async function teardown(f: Fix | undefined) {
    if (!f) return;
    await deleteMessageLogRows(A, [f.sf.studentId]);
    await removeGuardiansOf(A, f.sf.studentId);
    await deleteScheduleFixture(A, f.sf);
  }

  test.beforeAll(async ({}, info) => {
    test.setTimeout(120_000);
    tag = info.project.name === "phone" ? "P" : "D";
    for (const old of await findScheduleFixtures(A, `AP130-${tag}-%`)) await teardown({ sf: old.main, phone: "" });
    b1 = await build(`AP130-${tag}-1`, `Học Viên Duyệt Một ${tag} (Mẫu)`, CENTER_A.branch1);
    b2 = await build(`AP130-${tag}-2`, `Học Viên Duyệt Hai ${tag} (Mẫu)`, CENTER_A.branch2);
    const [approve, discard, detail, other] = await insertWaitingMessages(A, [
      { branchId: CENTER_A.branch1, studentId: b1.sf.studentId, text: `Tin chờ duyệt một ${tag} (Mẫu).` },
      { branchId: CENTER_A.branch1, studentId: b1.sf.studentId, text: `Tin chờ duyệt hai ${tag} (Mẫu).` },
      { branchId: CENTER_A.branch1, studentId: b1.sf.studentId, text: `Tin chờ duyệt ba ${tag} (Mẫu).` },
      { branchId: CENTER_A.branch2, studentId: b2.sf.studentId, text: `Tin chi nhánh khác ${tag} (Mẫu).` },
    ]);
    w = { approve, discard, detail, other };
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await teardown(b1);
    await teardown(b2);
  });

  const row = (page: Page, id: string) => page.locator(`[data-message-id="${id}"]:visible`);

  test("lists the manager's branch only without any text, approves one, discards one, and the log shows who decided", async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(url(baseURL, "/staff/messages/approval"));
    await expect(page.getByRole("heading", { level: 1, name: "Chờ duyệt" })).toBeVisible();
    await expect(row(page, w.approve)).toBeVisible();
    await expect(row(page, w.discard)).toBeVisible();
    await expect(row(page, w.other)).toHaveCount(0);
    // No text in the queue: it opens only on the message (which is audited).
    const body = await page.locator("main").innerText();
    expect(body).not.toContain("Tin chờ duyệt một");
    expect(await noOverflow(page)).toBe(true);
    await shot(page, "approval-queue");

    // "Duyệt tất cả" asks first and acts on nothing when declined.
    await page.getByTestId("message-approveAll").click();
    await expect(page.getByRole("dialog")).toContainText("tin đang hiện trên trang này");
    await page.getByRole("button", { name: "Không" }).click();
    await expect(row(page, w.approve)).toBeVisible();

    // Approve one: queued, decided by the manager; it leaves the queue.
    await row(page, w.approve).getByTestId("message-approve").click();
    await expect(row(page, w.approve)).toHaveCount(0);
    expect(await messageDecisionOf(A, w.approve)).toMatchObject({ status: "queued", approval_decision: "approved", approval_decided_by: BM.id, decided: true });
    expect((await auditEntriesOfEntity(A, "message.approved", w.approve))[0]).toMatchObject({ branch_id: CENTER_A.branch1, data: { bulk: false } });

    // Discard one, after a confirmation.
    await row(page, w.discard).getByTestId("message-discard").click();
    await expect(page.getByRole("dialog")).toContainText("không được gửi");
    await page.getByTestId("message-discard-confirm").click();
    await expect(row(page, w.discard)).toHaveCount(0);
    expect(await messageDecisionOf(A, w.discard)).toMatchObject({ status: "cancelled", approval_decision: "discarded", approval_decided_by: BM.id });
    expect((await auditEntriesOfEntity(A, "message.discarded", w.discard))[0]).toMatchObject({ data: { bulk: false } });

    // The log labels the discarded message and says who decided; the approved one is on its way.
    await page.goto(url(baseURL, `/staff/messages?student=${b1.sf.studentId}&status=cancelled&status=queued`));
    const labelled = page.locator('[data-testid="message-row"]:visible, [data-testid="message-card"]:visible');
    await expect(labelled).toHaveCount(2);
    await expect(page.getByText("Đã bỏ (không gửi)", { exact: true }).locator("visible=true").first()).toBeVisible();
    await page.goto(url(baseURL, `/staff/messages/${w.discard}`));
    await expect(page.getByTestId("message-status")).toHaveText("Đã bỏ (không gửi)");
    await expect(page.getByTestId("message-decision")).toContainText("Đã bỏ");
    await expect(page.getByTestId("message-decision")).toContainText(BM.fullName);
    await expect(page.getByTestId("message-decision-bar")).toHaveCount(0);
    await shot(page, "message-discarded");
  });

  test("the message page shows the text and the buttons; approving there queues it; another branch's message is not found", async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(url(baseURL, `/staff/messages/${w.detail}`));
    await expect(page.getByTestId("message-status")).toHaveText("Chờ duyệt");
    await expect(page.getByTestId("message-text")).toContainText(`Tin chờ duyệt ba ${tag} (Mẫu).`);
    await expect(page.getByTestId("message-decision-bar")).toBeVisible();
    await shot(page, "message-waiting");
    await page.getByTestId("message-decision-bar").getByTestId("message-approve").click();
    await expect(page.getByTestId("message-status")).toHaveText("Đang chờ gửi");
    await expect(page.getByTestId("message-decision")).toContainText("Đã duyệt");
    await expect(page.getByTestId("message-decision-bar")).toHaveCount(0);
    expect(await messageDecisionOf(A, w.detail)).toMatchObject({ status: "queued", approval_decision: "approved" });

    await page.goto(url(baseURL, `/staff/messages/${w.other}`));
    await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
    await expect(page.getByTestId("message-text")).toHaveCount(0);
    await page.goto(url(baseURL, `/staff/messages/approval?branch=${CENTER_A.branch2}`));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    expect((await messageDecisionOf(A, w.other)).status).toBe("waiting_approval");
  });

  test("the owner sees both branches' waiting messages and can filter by branch", async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL, "/staff/messages/approval"));
    await expect(row(page, w.other)).toBeVisible();
    await page.locator("#approval-branch").selectOption(CENTER_A.branch2);
    await page.getByRole("button", { name: "Lọc" }).click();
    await expect(page).toHaveURL(new RegExp(`branch=${CENTER_A.branch2}`));
    await expect(row(page, w.other)).toBeVisible();
    await expect(row(page, w.discard)).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
  });
});

test.describe("everyone else is refused", () => {
  for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
    test(`${role} gets 403 on the settings, the editor and the approval queue, and sees no menu entry`, async ({ page, baseURL }) => {
      await signIn(page, baseURL, CENTER_A.label, role);
      for (const path of ["/staff/settings/messages", `/staff/settings/messages/${TYPE}`, "/staff/messages/approval"]) {
        await page.goto(url(baseURL, path));
        await expect(page.getByText(FORBIDDEN), path).toBeVisible();
        await expect(page.getByTestId("message-types"), path).toHaveCount(0);
        await expect(page.getByTestId("editor-body"), path).toHaveCount(0);
        await expect(page.getByTestId("approval-count"), path).toHaveCount(0);
      }
      await expect(page.getByRole("link", { name: "Chờ duyệt", exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Mẫu tin nhắn", exact: true })).toHaveCount(0);
    });
  }

  test("a branch manager gets 403 on the settings and the editor, but reaches the approval queue", async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    for (const path of ["/staff/settings/messages", `/staff/settings/messages/${TYPE}`]) {
      await page.goto(url(baseURL, path));
      await expect(page.getByText(FORBIDDEN), path).toBeVisible();
      await expect(page.getByTestId("message-types"), path).toHaveCount(0);
      await expect(page.getByTestId("editor-body"), path).toHaveCount(0);
    }
    await page.goto(url(baseURL, "/staff/messages/approval"));
    await expect(page.getByRole("heading", { level: 1, name: "Chờ duyệt" })).toBeVisible();
    await expect(page.getByText(FORBIDDEN)).toHaveCount(0);
  });
});
