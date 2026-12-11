import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { childrenToAsk, consentPending, consentRows, PORTAL_CONSENT_WORDING_VERSION, portalConsentSchema, type ConsentChild } from "./schema";

const S1 = "00000000-0000-4000-8000-000000000001";
const S2 = "00000000-0000-4000-8000-000000000002";
const child = (studentId: string, portal: ConsentChild["decisions"]["portal"]): ConsentChild => ({
  studentId,
  fullName: "Mẫu",
  decisions: { messages: null, portal, data_use: null },
});

describe("consentPending / childrenToAsk", () => {
  it("asks about children without a granted portal consent only", () => {
    const list = [child(S1, "granted"), child(S2, null)];
    expect(consentPending(list)).toBe(true);
    expect(childrenToAsk(list).map((c) => c.studentId)).toEqual([S2]);
    expect(consentPending([child(S1, "granted")])).toBe(false);
    expect(consentPending([])).toBe(false);
  });
});

describe("portalConsentSchema", () => {
  it("needs a decision for every scope of every child", () => {
    expect(portalConsentSchema.safeParse({ answers: [{ studentId: S1, messages: "granted", portal: "granted" }] }).success).toBe(false);
    expect(portalConsentSchema.safeParse({ answers: [{ studentId: S1, messages: "", portal: "granted", data_use: "granted" }] }).success).toBe(false);
    expect(portalConsentSchema.safeParse({ answers: [] }).success).toBe(false);
  });
  it("turns answers into one row per child and scope", () => {
    const input = portalConsentSchema.parse({
      answers: [{ studentId: S1, messages: "withdrawn", portal: "granted", data_use: "granted" }],
    });
    expect(consentRows(input)).toEqual([
      { studentId: S1, scope: "messages", decision: "withdrawn" },
      { studentId: S1, scope: "portal", decision: "granted" },
      { studentId: S1, scope: "data_use", decision: "granted" },
    ]);
  });
});

describe("placeholder wording (AC2)", () => {
  const doc = readFileSync(path.resolve(__dirname, "../../../docs/content/portal-consent.md"), "utf8");
  it("the screen's text is the template in docs/content, with its version", () => {
    const c = vi.portalConsent;
    for (const text of [c.title, c.placeholderNotice, c.intro, c.portalDeclineNote, vi.portalSignIn.notices.consent_declined]) {
      expect(doc).toContain(text);
    }
    for (const s of Object.values(c.scopes)) {
      expect(doc).toContain(s.label);
      expect(doc).toContain(s.description);
    }
    expect(doc).toContain(PORTAL_CONSENT_WORDING_VERSION);
    expect(doc).toMatch(/PLACEHOLDER/);
  });
});
