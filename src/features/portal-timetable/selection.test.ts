import { describe, expect, it } from "vitest";
import { childHref, selectChild, showChildSwitcher, type PortalChild } from "./selection";

const AN: PortalChild = { studentId: "0b6c2f8e-1f2a-4c3d-9e4f-5a6b7c8d9e01", fullName: "Nguyễn Văn An (Mẫu)" };
const BINH: PortalChild = { studentId: "0b6c2f8e-1f2a-4c3d-9e4f-5a6b7c8d9e02", fullName: "Nguyễn Thị Bình (Mẫu)" };
const UNLINKED = "0b6c2f8e-1f2a-4c3d-9e4f-5a6b7c8d9e99";

describe("selectChild (#44)", () => {
  it("defaults to the first child the database returned", () => {
    expect(selectChild([AN, BINH], undefined)).toEqual({ status: "ok", child: AN });
  });

  it("selects a linked child by id, in any letter case", () => {
    expect(selectChild([AN, BINH], BINH.studentId)).toEqual({ status: "ok", child: BINH });
    expect(selectChild([AN, BINH], BINH.studentId.toUpperCase())).toEqual({ status: "ok", child: BINH });
  });

  it("refuses an id that is not one of the account's children (AC4)", () => {
    expect(selectChild([AN, BINH], UNLINKED)).toEqual({ status: "not_found" });
    expect(selectChild([], UNLINKED)).toEqual({ status: "not_found" });
  });

  it("refuses malformed or repeated parameters instead of guessing", () => {
    for (const bad of ["", "abc", `${AN.studentId}x`, "' or 1=1 --"]) expect(selectChild([AN], bad)).toEqual({ status: "not_found" });
    expect(selectChild([AN, BINH], [AN.studentId, BINH.studentId])).toEqual({ status: "not_found" });
  });

  it("says when the account sees no student", () => {
    expect(selectChild([], undefined)).toEqual({ status: "none" });
  });
});

describe("showChildSwitcher (AC1, AC3)", () => {
  it("only for a parent with two or more children", () => {
    expect(showChildSwitcher("guardian", [AN, BINH])).toBe(true);
    expect(showChildSwitcher("guardian", [AN])).toBe(false);
    expect(showChildSwitcher("guardian", [])).toBe(false);
    expect(showChildSwitcher("student", [AN])).toBe(false);
    expect(showChildSwitcher("student", [AN, BINH])).toBe(false);
  });
});

describe("childHref", () => {
  it("puts the child id in the query", () => {
    expect(childHref("/portal", AN.studentId)).toBe(`/portal?child=${AN.studentId}`);
  });
});
