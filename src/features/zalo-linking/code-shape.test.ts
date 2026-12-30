import { describe, expect, it } from "vitest";
import { generateLinkCode, parseLinkCode, ZALO_LINK_PATH as CODE_PATH, zaloLinkUrl } from "@/lib/messaging/zalo-link/code";
import { codeFromHash, zaloOaUrl } from "./code-shape";
import { ZALO_LINK_PATH } from "./paths";

describe("the code in the address of /zalo", () => {
  it("reads what the server writes, as the server's parser does", () => {
    for (let i = 0; i < 50; i++) {
      const code = generateLinkCode();
      expect(codeFromHash(new URL(zaloLinkUrl("https://mau.example", code)).hash)).toBe(code);
      expect(codeFromHash(`#${code.toLowerCase().replaceAll("-", "")}`)).toBe(parseLinkCode(code));
    }
  });

  it("refuses anything else", () => {
    for (const hash of ["", "#", "#LK-DEMA", "#LK-0000-0000-0000", "#hello", "#LK-DEMA-DEMA-DEMA-X", "#<script>"]) {
      expect(codeFromHash(hash), hash).toBeNull();
      expect(parseLinkCode(hash.slice(1)), hash).toBeNull();
    }
  });

  it("keeps one path and escapes the account id", () => {
    expect(ZALO_LINK_PATH).toBe(CODE_PATH);
    expect(zaloOaUrl("fake-oa-mau-a")).toBe("https://zalo.me/fake-oa-mau-a");
    expect(zaloOaUrl("a/../b?x")).toBe("https://zalo.me/a%2F..%2Fb%3Fx");
  });
});
