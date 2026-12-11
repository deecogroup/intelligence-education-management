import { describe, expect, it } from "vitest";
import { ageBucketOf, decodeOverdueCursor, encodeOverdueCursor, encodeTaskCursor, decodeTaskCursor, OVERDUE_BUCKET_RANGE } from "@/modules/records/overdue-params";
import { overdueQuery, parseOverdueParams, parseTaskParams, taskQuery } from "./params";

const ID = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";

describe("age buckets (#118 AC3)", () => {
  it("splits at 7 and 30 days, 30+ meaning more than 30", () => {
    expect([0, 7, 8, 30, 31, 400].map(ageBucketOf)).toEqual(["0-7", "0-7", "8-30", "8-30", "30+", "30+"]);
    expect(OVERDUE_BUCKET_RANGE["0-7"]).toEqual({ min: 0, max: 7 });
    expect(OVERDUE_BUCKET_RANGE["30+"]).toEqual({ min: 31, max: null });
  });
});

describe("cursors", () => {
  it("round-trips and drops anything malformed", () => {
    const c = { overdueSince: "2026-11-01", enrolmentId: ID };
    expect(decodeOverdueCursor(encodeOverdueCursor(c))).toEqual(c);
    expect(decodeTaskCursor(encodeTaskCursor({ dueOn: "2026-12-08", taskId: ID.toUpperCase() }))).toEqual({ dueOn: "2026-12-08", taskId: ID });
    for (const bad of [null, undefined, "", "not-base64!", "e30", "x".repeat(500), Buffer.from('["2026-13-40","x"]').toString("base64url")]) {
      expect(decodeOverdueCursor(bad)).toBeNull();
      expect(decodeTaskCursor(bad)).toBeNull();
    }
  });
});

describe("parseOverdueParams", () => {
  it("defaults to no filter", () => {
    expect(parseOverdueParams({})).toEqual({ branchId: null, branchProblem: false, bucket: null, cursor: null });
  });
  it("reads branch and age; flags a malformed branch instead of widening", () => {
    expect(parseOverdueParams({ branch: ID.toUpperCase(), age: "8-30" })).toMatchObject({ branchId: ID, bucket: "8-30", branchProblem: false });
    expect(parseOverdueParams({ branch: "nope", age: "9-9" })).toMatchObject({ branchId: null, bucket: null, branchProblem: true });
  });
  it("builds the query back", () => {
    expect(overdueQuery({})).toBe("");
    expect(overdueQuery({ branchId: ID, bucket: "30+", after: "abc" })).toBe(`?branch=${ID}&age=30%2B&after=abc`);
    expect(parseOverdueParams(Object.fromEntries(new URLSearchParams(overdueQuery({ bucket: "30+" }))))).toMatchObject({ bucket: "30+" });
  });
});

describe("parseTaskParams", () => {
  it("defaults to the caller's open tasks", () => {
    expect(parseTaskParams({})).toMatchObject({ scope: "mine", status: "open", branchId: null });
    expect(parseTaskParams({ scope: "branch", status: "done" })).toMatchObject({ scope: "branch", status: "done" });
    expect(parseTaskParams({ scope: "all", status: "closed" })).toMatchObject({ scope: "mine", status: "open" });
  });
  it("omits defaults from the query", () => {
    expect(taskQuery({ scope: "mine", status: "open" })).toBe("");
    expect(taskQuery({ scope: "branch", status: "done" })).toBe("?scope=branch&status=done");
  });
});
