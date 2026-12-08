import { describe, expect, it } from "vitest";
import {
  decodeStudentCursor,
  encodeStudentCursor,
  escapeLike,
  parseStudentListParams,
  parseStudentSearch,
  studentListQuery,
} from "./student-list-params";

const ID = "00000000-0000-4000-8000-0000000000aa";

describe("parseStudentListParams", () => {
  it("keeps valid filters and drops malformed ones", () => {
    expect(
      parseStudentListParams({
        q: "  an  ",
        status: "enrolled",
        course: ID,
        branch: "x",
      }),
    ).toEqual({
      q: "an",
      status: "enrolled",
      courseId: ID,
      branchId: null,
      cursor: null,
    });
    expect(
      parseStudentListParams({ q: "a", status: "paused", course: "1" }),
    ).toMatchObject({
      q: null,
      status: null,
      courseId: null,
    });
  });

  it("takes the first of repeated params and cuts long terms", () => {
    const p = parseStudentListParams({
      q: ["xx".repeat(80), "b"],
      status: ["left", "lead"],
    });
    expect(p.q).toHaveLength(100);
    expect(p.status).toBe("left");
  });

  it("round-trips through the URL query", () => {
    const q = studentListQuery({
      q: "Ân",
      status: "lead",
      courseId: ID,
      branchId: ID,
      after: "abc",
    });
    const params = Object.fromEntries(new URLSearchParams(q.slice(1)));
    expect(parseStudentListParams(params)).toMatchObject({
      q: "Ân",
      status: "lead",
      courseId: ID,
      branchId: ID,
    });
    expect(studentListQuery({})).toBe("");
  });
});

describe("parseStudentSearch", () => {
  it.each([
    ["0912.345 678", "0912345678"],
    ["+ 84 912 345 678", "0912345678"],
    ["+84 912 345 678", "0912345678"],
    ["+84 0912 345 678", "0912345678"],
    ["84912345678", "0912345678"],
    ["0084912345678", "0912345678"],
    ["345 678", "345678"],
    ["(091) 2345", "0912345"],
  ])("reads %s as phone digits %s", (term, digits) => {
    expect(parseStudentSearch(term).phoneDigits).toBe(digits);
  });

  it("does not treat names, codes or short numbers as phones", () => {
    expect(parseStudentSearch("Nguyễn An").phoneDigits).toBeNull();
    expect(parseStudentSearch("HV000123").phoneDigits).toBeNull();
    expect(parseStudentSearch("12").phoneDigits).toBeNull();
  });
});

describe("escapeLike", () => {
  it("escapes wildcards and the escape character", () => {
    expect(escapeLike(String.raw`50%_a\b`)).toBe(String.raw`50\%\_a\\b`);
  });
});

describe("student cursor", () => {
  it("round-trips and rejects tampering", () => {
    const c = { name: "nguyễn văn an", id: ID };
    expect(decodeStudentCursor(encodeStudentCursor(c))).toEqual(c);
    expect(decodeStudentCursor("not-base64")).toBeNull();
    expect(
      decodeStudentCursor(
        Buffer.from('["a","not-a-uuid"]').toString("base64url"),
      ),
    ).toBeNull();
    expect(decodeStudentCursor(undefined)).toBeNull();
  });
});
