import { describe, expect, it } from "vitest";
import { ZALO_LINK_CODE_PATTERN } from "@/db/schema";
import { generateLinkCode, hashLinkCode, parseLinkCode, redactLinkCodes, zaloLinkUrl } from "./code";

describe("Zalo link codes (ADR 0029 §2)", () => {
  it("generates codes in the form the database refuses in stored texts", () => {
    const codes = Array.from({ length: 200 }, generateLinkCode);
    for (const c of codes) expect(c).toMatch(new RegExp(`^${ZALO_LINK_CODE_PATTERN}$`));
    expect(new Set(codes).size).toBe(200);
  });

  it("reads a text that is a code as a whole, in any case and with or without separators", () => {
    for (const t of ["LK-7K3M-9QWT-4HXP", " lk-7k3m-9qwt-4hxp\n", "LK7K3M9QWT4HXP", "Lk 7K3M 9QWT 4HXP"]) {
      expect(parseLinkCode(t), t).toBe("LK-7K3M-9QWT-4HXP");
    }
  });

  it("leaves everything else an ordinary message", () => {
    for (const t of [
      "",
      "7K3M-9QWT-4HXP",
      "LK-7K3M-9QWT",
      "LK-7K3M-9QWT-4HXPA",
      "LK-0K3M-9QWT-4HXP",
      "LK-IK3M-9QWT-4HXP",
      "mã của tôi là LK-7K3M-9QWT-4HXP",
      "https://mau-a.example.com/zalo#LK-7K3M-9QWT-4HXP",
    ]) {
      expect(parseLinkCode(t), t).toBeNull();
    }
  });

  it("redacts a code inside a longer text in every form the parser accepts, and leaves other text alone", () => {
    for (const form of ["LK-7K3M-9QWT-4HXP", "lk-7k3m-9qwt-4hxp", "LK7K3M9QWT4HXP", "lk 7k3m 9qwt 4hxp", "Lk - 7K3M\n9QWT--4HXP"]) {
      expect(parseLinkCode(form), form).toBe("LK-7K3M-9QWT-4HXP");
      expect(redactLinkCodes(`Mã của tôi là ${form}, cảm ơn`), form).toBe("Mã của tôi là ***, cảm ơn");
      expect(redactLinkCodes(form), form).toBe("***");
    }
    for (const t of ["Con xin nghỉ học hôm nay", "LK-7K3M-9QWT", "talk 7k3m 9qwt 4hxp", "lk7k3m9qwt4hxpabc", "https://example.invalid/lk"]) {
      expect(redactLinkCodes(t), t).toBe(t);
    }
  });

  it("hashes the canonical form, and builds and redacts the address", () => {
    const code = generateLinkCode();
    expect(hashLinkCode(parseLinkCode(code.toLowerCase())!)).toBe(hashLinkCode(code));
    expect(hashLinkCode(code)).toMatch(/^[0-9a-f]{64}$/);
    const url = zaloLinkUrl("https://mau-a.example.com", code);
    expect(url).toBe(`https://mau-a.example.com/zalo#${code}`);
    expect(redactLinkCodes(`Theo dõi: ${url}\nCảm ơn`)).toBe("Theo dõi: https://mau-a.example.com/zalo#***\nCảm ơn");
  });
});
