import { describe, expect, it } from "vitest";
import { itemHref, messageContent, missingFields, parseItemRef, readExtracted } from "./content";

const ID = "00000000-0000-4000-8000-000000000001";

describe("what was read", () => {
  it("reads only well-formed fields of a stored draft", () => {
    expect(readExtracted({ fromDate: "2026-01-05", reason: "sick" }, ID)).toEqual({ studentId: ID, fromDate: "2026-01-05", toDate: "2026-01-05", reason: "sick" });
    for (const bad of [null, "text", 7, [], { fromDate: "tomorrow", toDate: 3, reason: "flu" }]) {
      expect(readExtracted(bad, null)).toEqual({ studentId: null, fromDate: null, toDate: null, reason: null });
    }
  });

  it("names what is missing", () => {
    expect(missingFields({ studentId: null, fromDate: null, toDate: null, reason: null })).toEqual(["student", "dates", "reason"]);
    expect(missingFields({ studentId: ID, fromDate: "2026-01-05", toDate: "2026-01-05", reason: null })).toEqual(["reason"]);
    expect(missingFields({ studentId: ID, fromDate: "2026-01-05", toDate: "2026-01-05", reason: "other" })).toEqual([]);
  });
});

describe("one message", () => {
  it("is text, a pressed button without its child, or something not stored", () => {
    expect(messageContent("Con nghỉ", null)).toEqual({ kind: "text", text: "Con nghỉ" });
    expect(messageContent(null, null)).toEqual({ kind: "unsupported", caption: null });
    expect(messageContent("ảnh", { kind: "unsupported", event: "user_send_image" })).toEqual({ kind: "unsupported", caption: "ảnh" });
    expect(messageContent(null, { kind: "absence", version: 1, studentId: ID, fromDate: "2026-01-05", reason: "x" })).toEqual({
      kind: "button",
      fromDate: "2026-01-05",
      toDate: null,
      reason: null,
    });
    expect(messageContent(null, { kind: "link_code", outcome: "expired" })).toEqual({ kind: "unsupported", caption: null });
  });
});

describe("item addresses", () => {
  it("round-trips both kinds and refuses anything else", () => {
    for (const kind of ["conversation", "messages"]) expect(itemHref(parseItemRef(kind, ID)!)).toBe(`/staff/absences/review/${kind}/${ID}`);
    expect(parseItemRef("other", ID)).toBeNull();
    expect(parseItemRef("conversation", "1")).toBeNull();
  });
});
