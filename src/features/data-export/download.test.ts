import { describe, expect, it } from "vitest";
import { exportFileName } from "./download";

describe("exportFileName (#181)", () => {
  it("is du-lieu-<subdomain>-<yyyyMMdd>.zip, ASCII only", () => {
    expect(exportFileName("mau-a.localhost:3000", "2026-12-16")).toBe("du-lieu-mau-a-20261216.zip");
    expect(exportFileName("Mau-A.example.test", "2026-01-05")).toBe("du-lieu-mau-a-20260105.zip");
  });

  it("never lets the host break the header", () => {
    expect(exportFileName('a";x=1.example.test', "2026-12-16")).toBe("du-lieu-ax1-20261216.zip");
    expect(exportFileName(null, "2026-12-16")).toBe("du-lieu-trung-tam-20261216.zip");
    expect(exportFileName("", "2026-12-16")).toBe("du-lieu-trung-tam-20261216.zip");
  });
});
