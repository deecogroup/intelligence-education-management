import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { signIn } from "./sign-in";

// Staff pages live on a center subdomain (#4).
// Runs with FEATURE_IMPORT_WIZARD=demo (see playwright.config.ts) on the seeded fake centers,
// signed in as their seeded staff users; files go to a temporary storage directory.
const sample = path.join(__dirname, "fixtures", "hoc-vien-mau.csv");

/**
 * Signs in as `role` in the browser, then returns headers for direct API calls. Node does not
 * resolve *.localhost, so calls go to baseURL with the center's Host and the session cookie.
 */
async function apiHeaders(page: Page, baseURL: string | undefined, role: string, center: string = CENTER_A.label) {
  await signIn(page, baseURL, center, role);
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  return { host: new URL(centerUrl(baseURL, center)).host, cookie };
}
const csvFile = (text: string) => ({ name: "a.csv", mimeType: "text/csv", buffer: Buffer.from(text) });

test("upload a CSV, see the preview, fix the mapping and save it", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nhập học viên từ Excel");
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
  await page.getByRole("button", { name: "Lưu cách ghép cột" }).click();
  await expect(page.locator("main").getByRole("alert")).toHaveText("Chưa ghép cột cho trường bắt buộc: Số điện thoại phụ huynh.");

  await choose(3, "Số điện thoại phụ huynh (bắt buộc)");
  await choose(5, "Bỏ qua");
  await page.getByRole("button", { name: "Lưu cách ghép cột" }).click();
  await expect(page.getByText("Đã lưu cách ghép cột.", { exact: false })).toBeVisible();

  // The same headers again: the saved mapping is offered.
  await page.getByRole("button", { name: "Tải file khác" }).click();
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(sample);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.getByText("Đã dùng cách ghép cột đã lưu")).toBeVisible();
  await expect(field(5)).toHaveText("Bỏ qua");
});

test("an unsupported file shows a Vietnamese error", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "cu.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Chỉ nhận file .xlsx hoặc .csv");
});

for (const role of ["teacher", "hr", "accountant"]) {
  test(`${role} cannot upload (403)`, async ({ page, request, baseURL }) => {
    const res = await request.post("/api/import/files", {
      headers: await apiHeaders(page, baseURL, role),
      multipart: { branchId: CENTER_A.branch1, file: csvFile("Họ tên\nA\n") },
    });
    expect(res.status()).toBe(403);
  });
}

test("signed-out requests are refused (401)", async ({ request, baseURL }) => {
  const res = await request.post("/api/import/files", {
    headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host },
    multipart: { branchId: CENTER_A.branch1, file: csvFile("Họ tên\nA\n") },
  });
  expect(res.status()).toBe(401);
});

test("sales cannot upload for a branch they do not work in (403)", async ({ page, request, baseURL }) => {
  const res = await request.post("/api/import/files", {
    headers: await apiHeaders(page, baseURL, "sales"),
    multipart: { branchId: CENTER_A.branch1, file: csvFile("Họ tên\nA\n") },
  });
  expect(res.status()).toBe(403);
});

test("roles that do not import cannot save a mapping (403); another center cannot see the job (404)", async ({ browser, baseURL }) => {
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

  for (const role of ["teacher", "hr", "accountant"]) {
    const other = await as(role);
    expect((await put(other.headers)).status()).toBe(403);
    await other.context.close();
  }
  const otherCenter = await as("owner", CENTER_B.label);
  expect((await put(otherCenter.headers)).status()).toBe(404);
  expect((await put(owner.headers)).status()).toBe(200);
  await otherCenter.context.close();
  await owner.context.close();
});
