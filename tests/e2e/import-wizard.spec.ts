import { expect, test } from "@playwright/test";
import path from "node:path";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";

// Staff pages live on a center subdomain (#4).
// Runs with FEATURE_IMPORT_WIZARD=demo (see playwright.config.ts): the seeded fake center from
// the subdomain, a seeded user per role (x-demo-role), the database and a temporary file storage directory.
const sample = path.join(__dirname, "fixtures", "hoc-vien-mau.csv");

test("upload a CSV, see the preview, fix the mapping and save it", async ({ page, baseURL }) => {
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
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "cu.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Chỉ nhận file .xlsx hoặc .csv");
});

for (const role of ["teacher", "hr", "accountant"]) {
  test(`${role} cannot upload (403)`, async ({ request, baseURL }) => {
    const res = await request.post("/api/import/files", {
      // Node does not resolve *.localhost, so send the center's Host header directly.
      headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, "x-demo-role": role },
      multipart: { branchId: CENTER_A.branch1, file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên\nA\n") } },
    });
    expect(res.status()).toBe(403);
  });
}

test("sales cannot upload for a branch they do not work in (403)", async ({ request, baseURL }) => {
  const res = await request.post("/api/import/files", {
    headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, "x-demo-role": "sales" },
    multipart: { branchId: CENTER_A.branch1, file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên\nA\n") } },
  });
  expect(res.status()).toBe(403);
});

test("a job of another center is not found (404)", async ({ request, baseURL }) => {
  const host = (label: string) => new URL(centerUrl(baseURL, label)).host;
  const up = await request.post("/api/import/files", {
    headers: { host: host(CENTER_A.label) },
    multipart: { branchId: CENTER_A.branch1, file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên,SĐT phụ huynh\nA,0100000001\n") } },
  });
  expect(up.status()).toBe(201);
  const { jobId } = await up.json();
  const res = await request.put(`/api/import/jobs/${jobId}/mapping`, {
    headers: { host: host(CENTER_B.label), "content-type": "application/json" },
    data: { mapping: ["studentFullName", "parentPhone"] },
  });
  expect(res.status()).toBe(404);

  for (const role of ["teacher", "hr", "accountant"]) {
    const refused = await request.put(`/api/import/jobs/${jobId}/mapping`, {
      headers: { host: host(CENTER_A.label), "content-type": "application/json", "x-demo-role": role },
      data: { mapping: ["studentFullName", "parentPhone"] },
    });
    expect(refused.status()).toBe(403);
  }
});
