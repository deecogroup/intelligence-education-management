import { expect, test, type Page, type TestInfo } from "@playwright/test";
import path from "node:path";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { uniqueFakePhone } from "./fake-phone";
import { auditEntriesOf, deleteEnrolmentsOf, deniedEntriesOf, SEED, moveLeadAsOwner, seedUser, studentByName } from "./db";
import { signIn } from "./sign-in";

// Staff pages live on a center subdomain (#4), behind sign-in (#5), with role × branch checks
// (#6). Runs with FEATURE_IMPORT_WIZARD=on (see playwright.config.ts) on the seeded fake
// centers, signed in as their seeded staff users; files go to a temporary storage directory.
// Seed center A: sales works at branch 2 only; teacher, HR and accountant at both branches.
const sample = path.join(__dirname, "fixtures", "hoc-vien-mau.csv");
const [BRANCH_1, BRANCH_2] = SEED.A.branches;

/** Posts a small CSV to the upload API from the signed-in page (same origin, session cookie). */
async function uploadAs(page: Page, branchId: string) {
  return page.evaluate(async (branch) => {
    const form = new FormData();
    form.set("branchId", branch);
    form.set("file", new File(["Họ tên\nA\n"], "a.csv", { type: "text/csv" }));
    const res = await fetch("/api/import/files", { method: "POST", body: form });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, branchId);
}

/**
 * Signs in as `role` in the browser, then returns headers for direct API calls. Node does not
 * resolve *.localhost, so calls go to baseURL with the center's Host and the session cookie.
 */
async function apiHeaders(page: Page, baseURL: string | undefined, role: string, center: string = CENTER_A.label) {
  await signIn(page, baseURL, center, role);
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  // The Origin a page of the center sends: mutating routes refuse a request without one (#255).
  const url = new URL(centerUrl(baseURL, center));
  return { host: url.host, cookie, origin: url.origin };
}
const csvFile = (text: string) => ({ name: "a.csv", mimeType: "text/csv", buffer: Buffer.from(text) });

test("upload a CSV, see the preview, fix the mapping and save it", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nhập dữ liệu từ file");
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(sample);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();

  await expect(page.getByRole("heading", { name: "Bước 2: Ghép cột" })).toBeVisible();
  await expect(page.getByText("3 dòng dữ liệu")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Trần Thị Mẫu" })).toBeVisible();

  const field = (column: number) => page.locator(`[data-column="${column}"]`);
  const choose = async (column: number, option: string) => {
    await field(column).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  await expect(field(0)).toHaveText("Bỏ qua"); // STT ignored
  await expect(field(1)).toHaveText("Họ và tên học viên (bắt buộc)");
  await expect(field(3)).toHaveText("Số điện thoại phụ huynh (bắt buộc)");

  // A required field left unmapped blocks saving, naming the field.
  await choose(3, "Bỏ qua");
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.locator("main").getByRole("alert")).toHaveText("Chưa ghép cột cho trường bắt buộc: Số điện thoại phụ huynh.");

  await choose(3, "Số điện thoại phụ huynh (bắt buộc)");
  await choose(5, "Bỏ qua");
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByText("Đã lưu cách ghép cột.", { exact: false })).toBeVisible();

  // Step 3 runs the check at once; three clean rows.
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
  await expect(page.locator('[data-summary="studentsToCreate"] dd')).toHaveText("3");
  await expect(page.getByText("Không có dòng nào cần xem lại.")).toBeVisible();

  // The same headers again: the saved mapping is offered.
  await page.getByRole("button", { name: "Sửa cách ghép cột" }).click();
  await page.getByRole("button", { name: "Tải file khác" }).click();
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(sample);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.getByText("Đã dùng cách ghép cột đã lưu")).toBeVisible();
  await expect(field(5)).toHaveText("Bỏ qua");
});

test("check a file with repeats and errors, choose what to do, download the error file", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const rows = [
    "Họ và tên,SĐT phụ huynh,Ngày sinh",
    "Học Viên Lặp,0100000201,01/02/2015",
    "HỌC VIÊN LẶP,0100 000 201,",
    ",0100000202,",
    "Học Viên Em,0100000201,32/13/2015",
  ];
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "kiem-tra.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();

  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
  await expect(page.getByText("1 sẵn sàng · 2 cần xem lại · 1 lỗi · 1 có thể trùng")).toBeVisible();
  const row = (n: number) => page.locator(`[data-row="${n}"]`);
  await expect(row(3)).toContainText("Có thể là hồ sơ trùng với dòng 2");
  await expect(row(4)).toContainText("Thiếu Họ và tên học viên.");
  await expect(row(5)).toContainText("Ngày sinh không đọc được, sẽ để trống.");

  // An error row blocks the commit until it is skipped.
  const commit = page.getByRole("button", { name: "Nhập vào hệ thống" });
  await expect(commit).toBeDisabled();
  await expect(page.getByText("Vui lòng sửa file hoặc chọn “Bỏ qua” cho 1 dòng lỗi")).toBeVisible();
  await page.getByRole("combobox", { name: "Xử lý dòng 4" }).click();
  await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");
  await expect(page.locator('[data-summary="skipped"] dd')).toHaveText("2");

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Tải file lỗi (.xlsx)" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^loi-nhap-[0-9a-f]{8}\.xlsx$/);
});

test("an unsupported file shows a Vietnamese error", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "cu.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Chỉ nhận file .xlsx hoặc .csv");
});

test("sales sees only their own branch and can upload there", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const picker = page.getByRole("combobox", { name: "Chi nhánh" }).last();
  await expect(picker).toHaveText(BRANCH_2.name);
  await picker.click();
  await expect(page.getByRole("option")).toHaveText([BRANCH_2.name]);
  await page.keyboard.press("Escape");
  expect((await uploadAs(page, BRANCH_2.id)).status).toBe(201);
});

for (const role of ["teacher", "hr", "accountant"]) {
  test(`${role} cannot upload (403) and the refusal is audited`, async ({ page, baseURL }) => {
    const since = new Date(Date.now() - 1000);
    await signIn(page, baseURL, CENTER_A.label, role);
    const res = await uploadAs(page, BRANCH_1.id);
    expect(res).toEqual({ status: 403, body: { error: { code: "auth.forbidden" } } });

    const entries = await deniedEntriesOf(SEED.A, seedUser(SEED.A, role).id, since);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0]).toMatchObject({ entity_type: "import_job", data: { permission: "import.write", role } });

    // The page itself shows the refusal instead of the wizard, except for the accountant, who
    // opens it for payment history only (#87; see payment-import.spec.ts), and HR, who opens it for teacher files only (#177; see schedule-import.spec.ts).
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    if (role === "accountant" || role === "hr") {
      await expect(page.getByLabel("File Excel hoặc CSV")).toBeVisible();
      return;
    }
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByLabel("File Excel hoặc CSV")).toHaveCount(0);
  });
}

test("sales cannot upload for a branch they do not work in (403, audited)", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  expect(await uploadAs(page, BRANCH_1.id)).toEqual({ status: 403, body: { error: { code: "auth.forbidden" } } });
  // Another center's branch is refused the same way.
  expect((await uploadAs(page, SEED.B.branches[0].id)).status).toBe(403);

  // Only the denials of the upload API: a background page load after sign-in can log another one
  // (e.g. teacher_timetable.read), which says nothing about this endpoint.
  const all = await deniedEntriesOf(SEED.A, seedUser(SEED.A, "sales").id, since);
  const entries = all.filter((e) => (e.data as { permission?: string } | null)?.permission === "import.write");
  expect(entries.map((e) => e.branch_id)).toContain(BRANCH_1.id);
  // A branch of another center is never stored.
  expect(all.map((e) => e.branch_id)).not.toContain(SEED.B.branches[0].id);
  for (const e of entries) expect(e.data).toMatchObject({ permission: "import.write", role: "sales" });
});

test("save a checked file: confirm, then see the students created", async ({ page, baseURL }, testInfo) => {
  // Unique per run and per project (both widths commit), so a rerun never meets its own rows.
  const phone = uniqueFakePhone();
  const tag = `${testInfo.project.name.replace(/\D/g, "")}${Date.now().toString(36).slice(-4).toUpperCase()}`;
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const rows = [
    "Họ và tên,SĐT phụ huynh,Họ tên phụ huynh,Giới tính",
    `Anh Mẫu ${tag},${phone},Phụ Huynh Mẫu,Nam`,
    `Em Mẫu ${tag},${phone},,Nữ`,
    `,${phone},,`,
  ];
  const fileName = `luu-${tag}.csv`;
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: fileName, mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
  await page.getByRole("combobox", { name: "Xử lý dòng 4" }).click();
  await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");

  await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
  await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();
  const counts = page.locator("[data-confirm-counts]");
  await expect(counts).toContainText("2 học viên mới");
  await expect(counts).toContainText("1 phụ huynh mới");
  await expect(counts).toContainText("1 dòng bỏ qua");
  await expect(page.getByText("Các cột sau chưa được lưu vào hồ sơ học viên trong phiên bản này: Giới tính.")).toBeVisible();
  await expect(page.getByText("Chưa có xác nhận đồng ý")).toBeVisible();

  await page.getByRole("button", { name: "Xác nhận nhập" }).click();
  await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
  await expect(page.locator('[data-result="created"] dd')).toHaveText("2");
  await expect(page.locator('[data-result="familiesCreated"] dd')).toHaveText("1");
  await expect(page.locator('[data-result="skipped"] dd')).toHaveText("1");
  await expect(page.locator('[data-result-row="2"]')).toContainText(`Anh Mẫu ${tag}`);
  await expect(page.locator('[data-result-row="2"]')).toContainText(/HV\d{6}/);
  await expect(page.locator('[data-result-row="4"]')).toContainText("Bỏ qua");

  await page.getByRole("button", { name: "Nhập file khác" }).click();
  await expect(page.getByRole("heading", { name: "Bước 1: Tải file lên" })).toBeVisible();

  // Undo (#31): the import is in the history; undoing it removes the students it created.
  await page.reload();
  const job = page.locator("[data-history-job]").filter({ hasText: fileName }).filter({ visible: true });
  await expect(job).toContainText("Đã nhập");
  await expect(job).toContainText("2 học viên");
  await job.getByRole("button", { name: `Hoàn tác lần nhập file ${fileName}` }).click();
  const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
  await expect(dialog.locator("[data-undo-ready]")).toContainText("Hệ thống sẽ xóa 2 học viên");
  await dialog.getByRole("button", { name: "Hoàn tác lần nhập" }).click();
  await expect(dialog).toBeHidden();
  await expect(job).toContainText("Đã hoàn tác");
  await expect(job.getByRole("button", { name: /Hoàn tác lần nhập file/ })).toHaveCount(0);
});

test("import enrolments: unknown courses are listed, then the enrolment is saved", async ({ page, baseURL }, testInfo) => {
  const student = SEED.A.records.students.find((s) => s.branchId === BRANCH_1.id && s.status === "enrolled")!;
  const course = SEED.A.records.courses.find((c) => c.branchIds.includes(BRANCH_1.id))!;
  // A start date no seed enrolment has, unique per run and project, removed again at the end.
  const day = new Date(Date.UTC(2015, 0, 1) + ((Date.now() / 1000 + Number(testInfo.project.name.length)) % 1800) * 86_400_000);
  const startDate = day.toISOString().slice(0, 10);
  const [y, m, d] = startDate.split("-");
  const tag = Date.now().toString(36).slice(-5).toUpperCase();
  try {
    await signIn(page, baseURL, CENTER_A.label);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
    await step.getByLabel("Chi nhánh").click();
    await page.getByRole("option", { name: BRANCH_1.name, exact: true }).click();
    await step.getByLabel("Loại dữ liệu").click();
    await page.getByRole("option", { name: "Ghi danh (khóa học đang học và đã học)" }).click();
    await expect(page.getByText("học viên phải có sẵn trong hệ thống")).toBeVisible();
    const rows = [
      "Mã HV,Khóa học,Ngày bắt đầu,Học phí,Trạng thái",
      `${student.studentCode},${course.name},${d}/${m}/${y},"4.500.000",đã hoàn thành`,
      `${student.studentCode},Khóa Chưa Có ${tag},${d}/${m}/${y},1000000,`,
    ];
    await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "ghi-danh.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
    await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
    await expect(page.locator('[data-column="1"]')).toHaveText("Khóa học (bắt buộc)");
    await expect(page.locator('[data-column="3"]')).toHaveText("Học phí áp dụng");
    await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();

    await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
    await expect(page.locator('[data-summary="enrolmentsToCreate"] dd')).toHaveText("1");
    await expect(page.locator('[data-summary="errors"] dd')).toHaveText("1");
    await expect(page.locator("[data-unknown-courses]")).toContainText(`Khóa Chưa Có ${tag}: 1 dòng`);
    await expect(page.locator('[data-row="3"]')).toContainText(`Khóa học “Khóa Chưa Có ${tag}” chưa có trong danh mục`);
    await page.getByRole("combobox", { name: "Xử lý dòng 3" }).click();
    await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
    await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");

    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await expect(page.locator("[data-confirm-counts]")).toContainText("1 ghi danh mới (0 đang học, 1 đã hoàn thành)");
    await expect(page.getByText("Ghi danh đã hoàn thành chỉ được lưu làm lịch sử")).toBeVisible();
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
    await expect(page.locator('[data-result="enrolmentsCreated"] dd')).toHaveText("1");
    await expect(page.locator('[data-result="pricesUnknown"] dd')).toHaveText("0");
    await expect(page.locator('[data-result-row="2"]')).toContainText(student.studentCode);
  } finally {
    await deleteEnrolmentsOf(SEED.A, student.id, startDate);
  }
});

/** Uploads a one-row CSV through the wizard, saves the mapping and waits for step 3; returns the job id and the mapping sent. */
async function toCheckStep(page: Page, baseURL: string | undefined) {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(csvFile("Họ và tên,SĐT phụ huynh\nHọc Viên Thử Lỗi,0100000301\n"));
  const uploaded = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/import/files");
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  const { jobId } = (await (await uploaded).json()) as { jobId: string };
  const mappingSent = page.waitForRequest((r) => r.method() === "PUT" && new URL(r.url()).pathname.endsWith("/mapping"));
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  const mappingBody = (await mappingSent).postData()!;
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Nhập vào hệ thống" })).toBeEnabled();
  return { jobId, mappingBody };
}

// Issue #70 AC1: a commit refused with a known code shows that code's text, not "nothing was saved".
test("a commit after another tab changed the mapping shows the check-first text and checks again", async ({ page, baseURL }) => {
  const { jobId, mappingBody } = await toCheckStep(page, baseURL);
  await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
  await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();

  // "Another tab" saves the mapping again: the stored check no longer holds.
  const status = await page.evaluate(
    async ({ id, body }) =>
      (await fetch(`/api/import/jobs/${id}/mapping`, { method: "PUT", headers: { "content-type": "application/json" }, body })).status,
    { id: jobId, body: mappingBody },
  );
  expect(status).toBe(200);

  await page.getByRole("button", { name: "Xác nhận nhập" }).click();
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toHaveText("Dữ liệu chưa được kiểm tra theo cách ghép cột hiện tại. Vui lòng kiểm tra lại trước khi nhập.");
  await expect(alert).not.toContainText("chưa có gì được lưu");
  // Not final: going back runs the check again and the commit is possible.
  await expect(page.getByRole("button", { name: "Xác nhận nhập" })).toBeEnabled();
  const rechecked = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/check"));
  await page.getByRole("button", { name: "Quay lại kiểm tra" }).click();
  expect((await rechecked).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Nhập vào hệ thống" })).toBeEnabled();
});

test("a commit refused as already finished shows the not-editable text and cannot be retried", async ({ page, baseURL }) => {
  await toCheckStep(page, baseURL);
  await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
  // The server answer of a job another tab already saved (issue #70 AC1).
  await page.route("**/api/import/jobs/*/commit", (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code: "import.not_editable" } }) }),
  );
  await page.getByRole("button", { name: "Xác nhận nhập" }).click();
  await expect(page.locator("main").getByRole("alert")).toHaveText(
    "Lần nhập này đã kết thúc nên không thay đổi được nữa. Để nhập tiếp, vui lòng tải file lên lại.",
  );
  await expect(page.getByRole("button", { name: "Xác nhận nhập" })).toBeDisabled();
});

// Issue #70 AC2: the check step shows the code's own text instead of the generic failure.
test("the check step shows the text of each known error code", async ({ page, baseURL }) => {
  await toCheckStep(page, baseURL);
  const alert = page.locator("main").getByRole("alert");
  const texts: Record<string, string> = {
    "import.no_mapping": "Chưa ghép cột cho file này. Vui lòng ghép cột trước khi kiểm tra.",
    "import.file_missing": "Không tìm thấy file đã tải lên. Vui lòng tải file lên lại.",
    "import.file_changed": "File đã tải lên không còn khớp với cách ghép cột. Vui lòng tải file lên lại.",
  };
  for (const [code, text] of Object.entries(texts)) {
    await page.route("**/api/import/jobs/*/check", (route) =>
      route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code } }) }),
    );
    await page.getByRole("button", { name: "Kiểm tra lại" }).click();
    await expect(alert, code).toHaveText(text);
    await page.unroute("**/api/import/jobs/*/check");
  }
  // An unknown code still shows the generic check failure.
  await page.route("**/api/import/jobs/*/check", (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code: "import.something_new" } }) }),
  );
  await page.getByRole("button", { name: "Kiểm tra lại" }).click();
  await expect(alert).toHaveText("Không kiểm tra được file. Vui lòng tải file lên lại.");
  await page.unroute("**/api/import/jobs/*/check");
  await page.getByRole("button", { name: "Kiểm tra lại" }).click();
  await expect(alert).toHaveCount(0);

  // A row action the server no longer allows (the ready row shows under "all rows").
  await page.getByRole("combobox", { name: "Hiển thị" }).click();
  await page.getByRole("option", { name: "Tất cả các dòng" }).click();
  await page.route("**/api/import/jobs/*/rows/2", (route) =>
    route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "import.action_not_allowed" } }) }),
  );
  await page.getByRole("combobox", { name: "Xử lý dòng 2" }).click();
  await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
  await expect(alert).toHaveText("Cách xử lý này không dùng được cho dòng đã chọn. Vui lòng tải lại trang rồi chọn lại.");
});

test("the upload API answers 401 without a session", async ({ request, baseURL }) => {
  const res = await request.post("/api/import/files", {
    // Node does not resolve *.localhost, so send the center's Host header directly.
    headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host },
    multipart: { branchId: BRANCH_1.id, file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên\nA\n") } },
  });
  expect(res.status()).toBe(401);
  expect(await res.json()).toEqual({ error: { code: "auth.unauthenticated" } });
});

test("roles that do not import students cannot save a mapping or commit (403; HR 404); another center cannot see the job (404)", async ({ browser, baseURL }) => {
  const as = async (role: string, center: string = CENTER_A.label) => {
    const context = await browser.newContext();
    const headers = await apiHeaders(await context.newPage(), baseURL, role, center);
    return { context, headers };
  };
  const owner = await as("owner");
  const up = await owner.context.request.post("/api/import/files", {
    headers: owner.headers,
    multipart: { branchId: CENTER_A.branch1, file: csvFile("Họ tên,SĐT phụ huynh\nA,0100000001\n") },
  });
  expect(up.status()).toBe(201);
  const { jobId } = await up.json();
  const put = (headers: Record<string, string>) =>
    owner.context.request.put(`/api/import/jobs/${jobId}/mapping`, {
      headers: { ...headers, "content-type": "application/json" },
      data: { mapping: ["studentFullName", "parentPhone"] },
    });

  const commit = (headers: Record<string, string>) => owner.context.request.post(`/api/import/jobs/${jobId}/commit`, { headers });

  for (const role of ["teacher", "hr", "accountant"]) {
    const other = await as(role);
    // HR imports teacher files (#177), so it passes the first gate; the database hides every other job from it.
    const refused = role === "hr" ? 404 : 403;
    expect((await put(other.headers)).status(), role).toBe(refused);
    expect((await commit(other.headers)).status(), role).toBe(refused);
    await other.context.close();
  }
  const otherCenter = await as("owner", CENTER_B.label);
  // Errors use the 0007 shape { error: { code, meta? } }.
  for (const res of [await put(otherCenter.headers), await commit(otherCenter.headers)]) {
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found" } });
  }
  // Not checked yet: nothing to commit.
  const early = await commit(owner.headers);
  expect(early.status()).toBe(409);
  expect(await early.json()).toEqual({ error: { code: "import.check_first" } });
  const badMapping = await owner.context.request.put(`/api/import/jobs/${jobId}/mapping`, {
    headers: { ...owner.headers, "content-type": "application/json" },
    data: { mapping: ["parentPhone", null] },
  });
  expect(badMapping.status()).toBe(422);
  expect(await badMapping.json()).toEqual({ error: { code: "import.missing_required", meta: { fields: "studentFullName" } } });
  expect((await put(owner.headers)).status()).toBe(200);
  await otherCenter.context.close();
  await owner.context.close();
});

// ----- Issue #271: an enrolment import moves the student's lead to "enrolled"; undo moves it back -----
// Fresh lead students have no enrolments, so no overdue tuition blocks the import. Leads are made by
// sales (branch 2) through the form, imported through the wizard, and checked on the lead board.

/** Signs in as another role on the same page (drops the old session first). */
async function signInAs(page: Page, baseURL: string | undefined, role: string) {
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, role);
}

const localToday = () => new Date().toLocaleDateString("sv", { timeZone: "Asia/Ho_Chi_Minh" });
const isPhoneProject = (info: TestInfo) => info.project.name === "phone";

async function addLeadAs(page: Page, baseURL: string | undefined, role: string, name: string): Promise<{ id: string; code: string }> {
  await signInAs(page, baseURL, role);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads/new"));
  const phone = uniqueFakePhone();
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Số điện thoại phụ huynh").fill(`${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`);
  await page.getByLabel("Nguồn").selectOption({ label: "Facebook" });
  await page.getByLabel("Mục tiêu học").fill("Giao tiếp cơ bản");
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Mẫu");
  await page.getByTestId("lead-save").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
  return studentByName(SEED.A, name);
}

/** The lead's card in a stage column (on a phone the stage tab is opened first). */
async function leadCardIn(page: Page, info: TestInfo, baseURL: string | undefined, stage: string, name: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
  if (isPhoneProject(info)) await page.getByTestId(`lead-tab-${stage}`).click();
  return page.getByTestId(`lead-column-${stage}`).getByTestId("lead-card").filter({ hasText: name });
}

/** Imports one active enrolment for the student code at branch 2 as `role`; returns the file name. */
async function importEnrolment(page: Page, baseURL: string | undefined, role: string, code: string, tag: string): Promise<{ fileName: string; jobId: string }> {
  const course = SEED.A.records.courses.find((c) => c.branchIds.includes(BRANCH_2.id))!;
  const [y, m, d] = localToday().split("-");
  await signInAs(page, baseURL, role);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  if (role === "owner") {
    await step.getByLabel("Chi nhánh").click();
    await page.getByRole("option", { name: BRANCH_2.name, exact: true }).click();
  }
  await step.getByLabel("Loại dữ liệu").click();
  await page.getByRole("option", { name: "Ghi danh (khóa học đang học và đã học)" }).click();
  const fileName = `ghi-danh-${tag}.csv`;
  const rows = ["Mã HV,Khóa học,Ngày bắt đầu,Học phí,Trạng thái", `${code},${course.name},${d}/${m}/${y},"4.500.000",đang học`];
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: fileName, mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  const uploaded = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/import/files");
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  const { jobId } = (await (await uploaded).json()) as { jobId: string };
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");
  await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
  await page.getByRole("button", { name: "Xác nhận nhập" }).click();
  await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
  await expect(page.locator('[data-result="enrolmentsCreated"] dd')).toHaveText("1");
  return { fileName, jobId };
}

async function undoImport(page: Page, baseURL: string | undefined, fileName: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const job = page.locator("[data-history-job]").filter({ hasText: fileName }).filter({ visible: true });
  await job.getByRole("button", { name: `Hoàn tác lần nhập file ${fileName}` }).click();
  const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
  await expect(dialog.locator("[data-undo-ready]")).toContainText("Hệ thống sẽ xóa 1 ghi danh");
  await dialog.getByRole("button", { name: "Hoàn tác lần nhập" }).click();
  await expect(dialog).toBeHidden();
  await expect(job).toContainText("Đã hoàn tác");
}

for (const role of ["owner", "sales"]) {
  test(`${role}: enrolment import moves the lead to enrolled (tile, board) and undo puts it back (#271)`, async ({ page, baseURL }, info) => {
    const since = new Date(Date.now() - 1000);
    const tag = `${info.project.name.replace(/\D/g, "")}${role[0]}${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const name = `Bé Tiềm Năng Nhập ${tag} (mẫu)`;
    const { id, code } = await addLeadAs(page, baseURL, "sales", name);
    const before = await leadCardIn(page, info, baseURL, "enquiry", name);
    await expect(before).toHaveCount(1);

    const { fileName, jobId } = await importEnrolment(page, baseURL, role, code, tag);
    await expect(page.locator('[data-result="leadsEnrolled"] dd')).toHaveText("1");
    const importer = seedUser(SEED.A, role);
    const committed = (await auditEntriesOf(SEED.A, importer.id, "import.committed", since)).find((e) => e.entity_id === jobId);
    expect(committed?.data?.enquiriesEnrolled).toBe(1);
    const moved = (await auditEntriesOf(SEED.A, importer.id, "lead.moved", since)).filter((e) => e.entity_id === id);
    expect(moved).toHaveLength(1);
    expect(moved[0].data).toMatchObject({ fromStage: "enquiry", toStage: "enrolled", automatic: true });
    expect(moved[0].data?.importJobId).toEqual(expect.any(String));

    await expect(await leadCardIn(page, info, baseURL, "enrolled", name)).toHaveCount(1);
    await expect(await leadCardIn(page, info, baseURL, "enquiry", name)).toHaveCount(0);

    await undoImport(page, baseURL, fileName);
    await expect(await leadCardIn(page, info, baseURL, "enquiry", name)).toHaveCount(1);
    await expect(await leadCardIn(page, info, baseURL, "enrolled", name)).toHaveCount(0);
    const undone = (await auditEntriesOf(SEED.A, importer.id, "import.undone", since)).find((e) => e.entity_id === jobId);
    expect(undone?.data).toMatchObject({ enquiriesRestored: 1, enquiriesKept: 0 });
  });
}

test("a lead a person moved after the import stays where they put it when the import is undone (#271)", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const tag = `${info.project.name.replace(/\D/g, "")}k${Date.now().toString(36).slice(-4).toUpperCase()}`;
  const name = `Bé Tiềm Năng Giữ ${tag} (mẫu)`;
  const { id, code } = await addLeadAs(page, baseURL, "sales", name);
  const { fileName, jobId } = await importEnrolment(page, baseURL, "owner", code, tag);
  await expect(page.locator('[data-result="leadsEnrolled"] dd')).toHaveText("1");

  // A person moves it on. The board refuses this while the student has an active enrolment (the
  // dialog says so), so the stage change is written directly, the same way the board writes it.
  await moveLeadAsOwner(SEED.A, id, "placement_test");

  await signInAs(page, baseURL, "owner");
  await undoImport(page, baseURL, fileName);
  await expect(await leadCardIn(page, info, baseURL, "placement_test", name)).toHaveCount(1);
  await expect(await leadCardIn(page, info, baseURL, "enquiry", name)).toHaveCount(0);
  const undone = (await auditEntriesOf(SEED.A, seedUser(SEED.A, "owner").id, "import.undone", since)).find((e) => e.entity_id === jobId);
  expect(undone?.data).toMatchObject({ enquiriesRestored: 0, enquiriesKept: 1 });
});
