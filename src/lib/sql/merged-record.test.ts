import { describe, expect, it } from "vitest";
import { isMergedRecordRefusal, mergedRecordFailure } from "./merged-record";
import { rosterGuardFailure } from "@/features/classes/roster";
import { makeupPlaceFailure } from "@/features/classes/makeup-places";

const pg = (constraint: string, extra: Record<string, unknown> = {}) => ({ code: "23514", constraint_name: constraint, ...extra });
const wrapped = (inner: unknown) => Object.assign(new Error("Failed query: insert into ..."), { cause: inner });

describe("isMergedRecordRefusal", () => {
  it.each(["student_merged_target", "guardian_merged_target"])("detects %s", (c) => {
    expect(isMergedRecordRefusal(pg(c))).toBe(true);
  });
  it("detects the `constraint` spelling", () => {
    expect(isMergedRecordRefusal({ code: "23514", constraint: "student_merged_target" })).toBe(true);
  });
  it("sees through wrapped driver errors, several levels deep", () => {
    expect(isMergedRecordRefusal(wrapped(pg("guardian_merged_target")))).toBe(true);
    expect(isMergedRecordRefusal(wrapped(wrapped(pg("student_merged_target"))))).toBe(true);
  });
  it("falls back to the trigger message when the constraint name is missing", () => {
    expect(isMergedRecordRefusal({ code: "23514", message: "this parent was merged into another record; use that record" })).toBe(true);
  });
  it("ignores other errors", () => {
    expect(isMergedRecordRefusal(pg("class_enrolment_course_guard"))).toBe(false);
    expect(isMergedRecordRefusal({ code: "23505", constraint_name: "student_merged_target" })).toBe(false);
    expect(isMergedRecordRefusal(new Error("student_merged_target"))).toBe(false);
    expect(isMergedRecordRefusal(null)).toBe(false);
    expect(isMergedRecordRefusal("x")).toBe(false);
  });
  it("does not loop on a cyclic cause", () => {
    const a: { cause?: unknown } = {};
    a.cause = a;
    expect(isMergedRecordRefusal(a)).toBe(false);
  });
});

describe("mergedRecordFailure", () => {
  it("answers with the record_merge.record_merged code, never naming the kept record", () => {
    expect(mergedRecordFailure(wrapped(pg("student_merged_target", { detail: "kept-id" })))).toEqual({ ok: false, error: { code: "record_merge.record_merged" } });
  });
  it("returns null for anything else", () => {
    expect(mergedRecordFailure(new Error("boom"))).toBeNull();
  });
});

describe("services that read 23514 as another reason", () => {
  it("class roster: a merged student is not 'not eligible'", () => {
    expect(rosterGuardFailure(wrapped(pg("student_merged_target")))).toEqual({ ok: false, error: { code: "record_merge.record_merged" } });
    expect(rosterGuardFailure(wrapped(pg("class_enrolment_course_guard")))).toEqual({ ok: false, error: { code: "classes.student_not_eligible" } });
  });
  it("make-up places: a merged student is not 'not eligible', other 23514 reasons keep their codes", () => {
    expect(makeupPlaceFailure(wrapped(pg("student_merged_target")))).toEqual({ ok: false, error: { code: "record_merge.record_merged" } });
    expect(makeupPlaceFailure(wrapped(pg("guardian_merged_target")))).toEqual({ ok: false, error: { code: "record_merge.record_merged" } });
    expect(makeupPlaceFailure(wrapped(pg("class_enrolment_makeup_credit")))).toEqual({ ok: false, error: { code: "makeup.credit_not_available" } });
    expect(makeupPlaceFailure(wrapped(pg("class_enrolment_course_guard")))).toEqual({ ok: false, error: { code: "makeup.not_eligible" } });
    expect(makeupPlaceFailure(new Error("boom"))).toBeNull();
  });
});
