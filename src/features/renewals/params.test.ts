import { describe, expect, it } from "vitest";
import { decodeRenewalCursor, encodeRenewalCursor, hasRenewalFilters, parseRenewalListParams, renewalListQuery } from "./params";

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";

describe("renewal list URL state (#127)", () => {
  it("defaults to open renewals, no filters and no cursor", () => {
    const p = parseRenewalListParams({});
    expect(p).toEqual({ branchId: null, branchProblem: false, status: "open", salesperson: null, courseId: null, dueFrom: null, dueTo: null, ended: null, cursor: null });
    expect(hasRenewalFilters(p)).toBe(false);
  });

  it("reads every filter and drops malformed values instead of failing", () => {
    const p = parseRenewalListParams({ branch: ID.toUpperCase(), status: "lost", salesperson: "me", course: ID, dueFrom: "2026-02-01", dueTo: "2026-02-30" });
    expect(p.branchId).toBe(ID);
    expect(p.status).toBe("lost");
    expect(p.salesperson).toBe("me");
    expect(p.courseId).toBe(ID);
    expect(p.dueFrom).toBe("2026-02-01");
    // 30 February is not a day.
    expect(p.dueTo).toBeNull();
    const bad = parseRenewalListParams({ branch: "nope", status: "weird", salesperson: "x", course: "y" });
    expect(bad.branchId).toBeNull();
    expect(bad.branchProblem).toBe(true);
    expect(bad.status).toBe("open");
    expect(bad.salesperson).toBeNull();
    expect(bad.courseId).toBeNull();
  });

  it("reads the ended month (#157) and drops anything else", () => {
    expect(parseRenewalListParams({ ended: "2026-11" }).ended).toBe("2026-11");
    expect(parseRenewalListParams({ ended: "2026-13" }).ended).toBeNull();
    expect(parseRenewalListParams({ ended: "2026-1" }).ended).toBeNull();
    expect(hasRenewalFilters(parseRenewalListParams({ ended: "2026-11" }))).toBe(true);
    expect(renewalListQuery({ status: "all", ended: "2026-11" })).toBe("?status=all&ended=2026-11");
  });

  it("knows the three salesperson shortcuts, a user id and the explicit everybody", () => {
    for (const v of ["me", "none", "any", ID]) expect(parseRenewalListParams({ salesperson: v }).salesperson).toBe(v);
  });

  it("round-trips the keyset cursor and refuses a forged one", () => {
    const c = { dueOn: "2026-03-09", id: ID };
    expect(decodeRenewalCursor(encodeRenewalCursor(c))).toEqual(c);
    expect(decodeRenewalCursor("2026-13-09_" + ID)).toBeNull();
    expect(decodeRenewalCursor("2026-03-09")).toBeNull();
    expect(decodeRenewalCursor("2026-03-09_'; drop table renewal; --")).toBeNull();
    expect(decodeRenewalCursor(undefined)).toBeNull();
  });

  it("builds a query string without the defaults", () => {
    expect(renewalListQuery({})).toBe("");
    expect(renewalListQuery({ status: "open" })).toBe("");
    expect(renewalListQuery({ status: "lost", salesperson: "none", after: "x" })).toBe("?status=lost&salesperson=none&after=x");
  });
});
