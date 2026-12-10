import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../../../messages/vi.json";
import type { ReceiptView } from "@/modules/records";
import { receiptDisplay } from "./display";
import { makeReceiptLabels } from "./labels";
import { renderReceiptPdf } from "./pdf";

const tr = createTranslator({ locale: "vi", messages, namespace: "receipt" });
const tp = createTranslator({ locale: "vi", messages, namespace: "payments" });
const labels = makeReceiptLabels((k, v) => tr(k as never, v as never), (k) => tp(k as never));

function view(patch: Partial<ReceiptView> = {}): ReceiptView {
  return {
    receiptId: "00000000-0000-4000-8000-000000000001",
    receiptNumber: "PT-2026-000123",
    issuedAt: new Date("2026-03-05T03:00:00Z"),
    center: { name: "Trung tâm Mẫu", logoUrl: "https://example.test/logo.png", primaryColor: "#336699", timeZone: "Asia/Ho_Chi_Minh" },
    branch: { id: "b1", code: "B1", name: "Chi nhánh Một", address: "1 Đường Mẫu, Quận Một" },
    paymentId: "p1",
    amountVnd: 1_500_000,
    method: "bank_transfer",
    paidAt: new Date("2026-03-04T17:00:00Z"),
    recordedBy: { id: "u1", fullName: "Nguyễn Thị Ánh Mẫu" },
    enrolmentId: "e1",
    student: { id: "s1", code: "HV0001", fullName: "Trần Văn Mẫu" },
    course: { id: "c1", name: "Tiếng Anh giao tiếp", level: "Cơ bản" },
    agreedPriceVnd: 3_000_000,
    paidTotalVnd: 1_500_000,
    balanceVnd: 1_500_000,
    voided: null,
    ...patch,
  };
}

const text = (pdf: Uint8Array): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "receipt-pdf-"));
  try {
    const file = path.join(dir, "r.pdf");
    writeFileSync(file, pdf);
    return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).normalize("NFC");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const hasPdftotext = (() => {
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("receiptDisplay for the portal (#132)", () => {
  it("leaves the recorded-by line out when asked, and keeps it otherwise", () => {
    const keys = (d: ReturnType<typeof receiptDisplay>) => d.rows.map((r) => r.key);
    expect(keys(receiptDisplay(view(), labels))).toContain("recordedBy");
    const portal = receiptDisplay(view({ recordedBy: { id: null, fullName: null } }), labels, { showRecordedBy: false });
    expect(keys(portal)).not.toContain("recordedBy");
    expect(JSON.stringify(portal)).not.toContain("—");
  });
});

describe("receiptDisplay", () => {
  it("shows the amount in figures and in words with a capital letter, in the tenant's time zone", () => {
    const d = receiptDisplay(view(), labels);
    expect(d.amount.words).toBe("Một triệu năm trăm nghìn đồng");
    expect(d.amount.figures).toContain("1.500.000");
    expect(d.rows.find((r) => r.key === "date")?.value).toBe("05/03/2026");
    expect(d.rows.find((r) => r.key === "balance")?.value).toMatch(/^Còn phải đóng: 1\.500\.000\s₫$/);
    expect(d.voided).toBeNull();
  });

  it("marks a voided receipt with the glossary spelling, keeps the number and shows the reason", () => {
    const d = receiptDisplay(view({ voided: { at: new Date("2026-03-06T05:00:00Z"), reason: "Nhập nhầm số tiền", byName: "Lê Mẫu" } }), labels);
    expect(d.voided?.mark).toBe("Đã hủy");
    expect(d.voided?.lines).toEqual(["Đã hủy ngày 06/03/2026", "Lý do: Nhập nhầm số tiền", "Người hủy: Lê Mẫu"]);
    expect(d.number).toBe("PT-2026-000123");
  });
});

describe("renderReceiptPdf", () => {
  // Locally the text tests skip without poppler; in CI a missing pdftotext must fail, not skip.
  it("has pdftotext in CI so the Vietnamese-letter assertions run", () => {
    if (process.env.CI) expect(hasPdftotext).toBe(true);
  });

  it("makes an A5 PDF with the embedded Vietnamese font", async () => {
    const pdf = await renderReceiptPdf(view(), labels);
    const head = Buffer.from(pdf.slice(0, 8)).toString("latin1");
    expect(head.startsWith("%PDF-")).toBe(true);
    const raw = Buffer.from(pdf).toString("latin1");
    expect(raw).toContain("BeVietnamPro-Regular");
    expect(raw).not.toContain("/Helvetica");
    expect(raw).toMatch(/\/MediaBox \[0 0 419\.5\d* 595\.2\d*\]/);
  });

  it.skipIf(!hasPdftotext && !process.env.CI)("keeps the number and the Vietnamese letters (text extraction)", async () => {
    const out = text(await renderReceiptPdf(view(), labels));
    for (const s of ["PT-2026-000123", "Trung tâm Mẫu", "Nguyễn Thị Ánh Mẫu", "Một triệu năm trăm nghìn đồng", "Chuyển khoản", "PHIẾU THU", "1.500.000"]) {
      expect(out).toContain(s);
    }
    expect(out).not.toContain("Đã hủy");
  });

  it.skipIf(!hasPdftotext && !process.env.CI)("marks a voided receipt and keeps its number", async () => {
    const out = text(
      await renderReceiptPdf(view({ voided: { at: new Date("2026-03-06T05:00:00Z"), reason: "Nhập nhầm số tiền", byName: null } }), labels),
    );
    expect(out).toContain("ĐÃ HỦY");
    expect(out).toContain("Lý do: Nhập nhầm số tiền");
    expect(out).toContain("PT-2026-000123");
  });

  it.skipIf(!hasPdftotext && !process.env.CI)("never fetches a remote logo and still renders a receipt for a missing local one", async () => {
    const out = text(await renderReceiptPdf(view({ center: { ...view().center, logoUrl: "/sample/does-not-exist.png" } }), labels));
    expect(out).toContain("Trung tâm Mẫu");
  });

  it.skipIf(!hasPdftotext && !process.env.CI)("renders without a logo for a traversal or malformed logo path (no throw)", async () => {
    for (const logoUrl of ["/..%2f..%2fetc%2fpasswd.png", "/a%ZZ.png", "/../../etc/passwd.png"]) {
      const out = text(await renderReceiptPdf(view({ center: { ...view().center, logoUrl } }), labels));
      expect(out).toContain("PT-2026-000123");
    }
  });
});
