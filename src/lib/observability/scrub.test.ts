import { describe, expect, it } from "vitest";
import { REDACTED, scrubPath, scrubStack, scrubText } from "./scrub";

describe("scrubText", () => {
  it.each([
    ["email", "failed for nguyen.van.a@example.com today", "nguyen.van.a@example.com"],
    ["local phone", "cannot send to 0901 234 567", "0901 234 567"],
    ["international phone", "cannot send to +84 901-234-567", "901-234-567"],
    ["phone no spaces", "phone 0901234567 unknown", "0901234567"],
    ["quoted name", 'invalid input value "Nguyễn Văn A" for column', "Nguyễn Văn A"],
    ["single-quoted", "value 'Tran Thi B' rejected", "Tran Thi B"],
    ["key pair", "Key (phone)=(0901234567) already exists", "0901234567"],
    ["bearer", "header Bearer abcdefghijklmnopqrstuvwxyz0123456789", "abcdefghij"],
    ["token", "link /l/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd failed", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd"],
  ])("removes %s", (_name, input, secret) => {
    const out = scrubText(input);
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
  });

  it("keeps plain diagnostic text and ids", () => {
    const text = "relation message does not exist for tenant 3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab";
    expect(scrubText(text)).toBe(text);
  });

  it("keeps the (column) name of a key pair", () => {
    expect(scrubText("Key (phone)=(0901234567) already exists")).toBe("Key (phone)=([redacted]) already exists");
  });

  it("truncates long text", () => {
    expect(scrubText("x ".repeat(500), 50).length).toBeLessThanOrEqual(53);
  });
});

describe("scrubPath", () => {
  it("drops the query string and fragment", () => {
    expect(scrubPath("/staff/students?phone=0901234567&q=Nguyen#top")).toBe("/staff/students");
  });
  it("replaces ids, numbers and tokens", () => {
    expect(scrubPath("/api/receipts/3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab/pdf")).toBe("/api/receipts/:id/pdf");
    expect(scrubPath("/l/AbCdEfGhIjKlMnOpQrStUvWxYz012345")).toBe("/l/:id");
    expect(scrubPath("/staff/classes/123")).toBe("/staff/classes/:id");
  });
  it("keeps ordinary segments", () => {
    expect(scrubPath("/portal/sign-in")).toBe("/portal/sign-in");
  });
});

describe("scrubStack", () => {
  it("keeps frames and drops the message lines", () => {
    const stack = "Error: boom for a@b.co\n    at fn (/app/x.ts:1:2)\n    at other (/app/y.ts:3:4)";
    const frames = scrubStack(stack);
    expect(frames).toEqual(["at fn (/app/x.ts:1:2)", "at other (/app/y.ts:3:4)"]);
  });
  it("keeps no text of a multi-line database error, quoted or not", () => {
    const stack = [
      'error: insert failed, detail: Failing row contains ("Nguyễn Văn A',
      '    at the home of Tran Thi B 12 Le Loi", 0901234567).',
      "Key (phone)=(0901234567)",
      "    at who knows: Tran Thi C",
      "    at fn (/app/x.ts:1:2)",
    ].join("\n");
    const out = scrubStack(stack);
    expect(out).toEqual(["at fn (/app/x.ts:1:2)"]);
    expect(out.join(" ")).not.toMatch(/Nguy|Tran|0901/);
  });
  it("scrubs a multi-line quoted value before splitting", () => {
    const stack = 'Error: bad "line one\n    at fn (/a.ts:1:1) secret-name\nline three"\n    at ok (/app/y.ts:3:4)';
    expect(scrubStack(stack)).toEqual(["at ok (/app/y.ts:3:4)"]);
  });
  it("handles a missing stack", () => {
    expect(scrubStack(undefined)).toEqual([]);
  });
});
