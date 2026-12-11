import { describe, expect, it } from "vitest";
import { cursorParam, parseCursor, readPortalExercises } from "./format";

const ID = "6AFEEEAC-5302-4D6A-A4F0-5969E8996770";

describe("lessons paging cursor (#95 AC1)", () => {
  it("round-trips the last row of a page", () => {
    const c = { startsAt: "2026-12-07T11:00:00.000Z", sessionId: ID.toLowerCase() };
    expect(parseCursor(cursorParam(c))).toEqual(c);
    expect(parseCursor(`2026-12-07T11:00:00Z_${ID}`)).toEqual(c);
  });

  it("starts at the newest for anything else", () => {
    for (const v of [undefined, "", "abc", `nope_${ID}`, "2026-12-07T11:00:00Z_x", ["a", "b"]]) expect(parseCursor(v)).toBeNull();
  });

  it("refuses dates Postgres cannot take or that are not plain ISO instants", () => {
    for (const d of ["+275760-09-13", "+275760-09-13T00:00:00Z", "1800-01-01T00:00:00Z", "2026-12-07", "Mon Dec 07 2026", "2026-13-45T99:99Z"])
      expect(parseCursor(`${d}_${ID}`)).toBeNull();
    expect(parseCursor(`2026-12-07T18:00:00+07:00_${ID}`)?.startsAt).toBe("2026-12-07T11:00:00.000Z");
  });
});

describe("readPortalExercises (#95 AC2)", () => {
  it("keeps well-formed rows and drops links that are not http(s)", () => {
    expect(
      readPortalExercises([
        { exercise_id: ID, sort_order: 1, title: "Bài 1", instructions: "Làm vở", link: "https://example.com/a", due_date: "2026-12-10" },
        { title: "Bài 2", instructions: "", link: "javascript:alert(1)", due_date: "2026-12-11" },
        { title: 3, due_date: "2026-12-11" },
        null,
      ]),
    ).toEqual([
      { title: "Bài 1", instructions: "Làm vở", link: "https://example.com/a", dueDate: "2026-12-10" },
      { title: "Bài 2", instructions: null, link: null, dueDate: "2026-12-11" },
    ]);
    expect(readPortalExercises("x")).toEqual([]);
  });
});
