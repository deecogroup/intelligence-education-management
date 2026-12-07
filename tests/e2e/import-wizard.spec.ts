import { expect, test } from "@playwright/test";
import path from "node:path";

// Runs with FEATURE_IMPORT_WIZARD=demo (see playwright.config.ts): fake tenant, in-memory storage.
const sample = path.join(__dirname, "fixtures", "hoc-vien-mau.csv");

test("upload a CSV, see the preview, fix the mapping and save it", async ({ page }) => {
  await page.goto("/import");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nhập học viên từ Excel");
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(sample);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();

  await expect(page.getByRole("heading", { name: "Bước 2: Ghép cột" })).toBeVisible();
  await expect(page.getByText("3 dòng dữ liệu")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Trần Thị Mẫu" })).toBeVisible();

  const field = (column: number) => page.locator(`select[data-column="${column}"]`);
  await expect(field(0)).toHaveValue(""); // STT ignored
  await expect(field(1)).toHaveValue("studentFullName");
  await expect(field(3)).toHaveValue("parentPhone");

  // A required field left unmapped blocks saving, naming the field.
  await field(3).selectOption("");
  await page.getByRole("button", { name: "Lưu cách ghép cột" }).click();
  await expect(page.locator("main").getByRole("alert")).toHaveText("Chưa ghép cột cho trường bắt buộc: Số điện thoại phụ huynh.");

  await field(3).selectOption("parentPhone");
  await field(5).selectOption("");
  await page.getByRole("button", { name: "Lưu cách ghép cột" }).click();
  await expect(page.getByRole("status")).toContainText("Đã lưu cách ghép cột");

  // The same headers again: the saved mapping is offered.
  await page.getByRole("button", { name: "Tải file khác" }).click();
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(sample);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.getByText("Đã dùng cách ghép cột đã lưu")).toBeVisible();
  await expect(field(5)).toHaveValue("");
});

test("an unsupported file shows a Vietnamese error", async ({ page }) => {
  await page.goto("/import");
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "cu.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Chỉ nhận file .xlsx hoặc .csv");
});

for (const role of ["teacher", "hr", "accountant"]) {
  test(`${role} cannot upload (403)`, async ({ request }) => {
    const res = await request.post("/api/import/files", {
      headers: { "x-demo-role": role },
      multipart: { branchId: "demo-branch-1", file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên\nA\n") } },
    });
    expect(res.status()).toBe(403);
  });
}

test("sales cannot upload for a branch they do not work in (403)", async ({ request }) => {
  const res = await request.post("/api/import/files", {
    headers: { "x-demo-role": "sales" },
    multipart: { branchId: "demo-branch-2", file: { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên\nA\n") } },
  });
  expect(res.status()).toBe(403);
});
