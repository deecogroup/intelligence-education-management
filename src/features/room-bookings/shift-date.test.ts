import { describe, expect, it } from "vitest";
import { anchorWithEnd, followStartDate, followTypedStart, type DateAnchor } from "./shift-date";

describe("followStartDate", () => {
  it("keeps the gap between start and end", () => {
    expect(followStartDate("2026-03-10", "2026-03-12", "2026-03-11")).toBe("2026-03-13");
    expect(followStartDate("2026-03-10", "2026-03-08", "2026-03-11")).toBe("2026-03-09");
  });
  it("crosses month and year ends", () => {
    expect(followStartDate("2026-12-30", "2027-01-02", "2026-12-31")).toBe("2027-01-03");
  });
  it("leaves the end date alone while a date is incomplete", () => {
    expect(followStartDate("2026-03-10", "", "2026-03-11")).toBe("2026-03-11");
    expect(followStartDate("2026-03-10", "2026-03-1", "2026-03-11")).toBe("2026-03-11");
    expect(followStartDate("", "2026-03-12", "2026-03-11")).toBe("2026-03-11");
  });
});

// Replays what a typed date field emits, one value per keystroke.
function replay(startEnd: [string, string], values: string[]) {
  let anchor: DateAnchor | null = { start: startEnd[0], end: startEnd[1] };
  let end = startEnd[1];
  for (const v of values) {
    const r = followTypedStart(anchor, v, end);
    anchor = r.anchor;
    end = r.end;
  }
  return end;
}

describe("followTypedStart (partial values per keystroke)", () => {
  it("select all and retype: the end follows once the date is complete", () => {
    const values = ["", "1", "18", "18/", "18/0", "18/03", "18/03/2", "18/03/20", "18/03/202", "2026-03-18"];
    expect(replay(["2026-03-10", "2026-03-11"], values)).toBe("2026-03-19");
  });
  it("Backspace edit 25/03 to 18/03 moves the end by 7 days, not by the last partial step", () => {
    // day 25 -> Backspace -> "2" (incomplete) -> "1" typed -> "18" (complete)
    const values = ["", "2026-03-2", "2026-03-18"];
    expect(replay(["2026-03-25", "2026-03-26"], values)).toBe("2026-03-19");
  });
  it("the complete mid-Backspace value 2026-03-02 shifts from the anchor, and the finished date ends in the right place", () => {
    // day 25 -> Backspace -> "2" is read as 2026-03-02 (complete) -> "1" typed -> 2026-03-18 (complete)
    const values = ["2026-03-02", "2026-03-18"];
    expect(replay(["2026-03-25", "2026-03-26"], ["2026-03-02"])).toBe("2026-03-03");
    expect(replay(["2026-03-25", "2026-03-26"], values)).toBe("2026-03-19");
  });
  it("a complete date in one step (paste) shifts once", () => {
    expect(replay(["2026-03-10", "2026-03-11"], ["2026-03-18"])).toBe("2026-03-19");
  });
  it("two complete changes in a row stay consistent", () => {
    expect(replay(["2026-03-10", "2026-03-11"], ["2026-03-18", "2026-03-20", "2026-03-10"])).toBe("2026-03-11");
  });
  it("an end date typed by hand becomes the new anchor end", () => {
    const a = anchorWithEnd({ start: "2026-03-10", end: "2026-03-11" }, "2026-03-10", "2026-03-12");
    expect(a).toEqual({ start: "2026-03-10", end: "2026-03-12" });
    expect(followTypedStart(a, "2026-03-11", "2026-03-12").end).toBe("2026-03-13");
    expect(anchorWithEnd(a, "2026-03-10", "2026-03-1")).toBe(a);
  });
  it("an end date typed while the start date is incomplete is not shifted when the start is finished", () => {
    let anchor: DateAnchor | null = { start: "2026-03-10", end: "2026-03-11" };
    let end = "2026-03-11";
    anchor = followTypedStart(anchor, "2026-03-1", end).anchor; // start half typed
    anchor = anchorWithEnd(anchor, "2026-03-1", "2026-03-20"); // end typed meanwhile
    end = "2026-03-20";
    const r = followTypedStart(anchor, "2026-03-18", end); // start finished
    expect(r.end).toBe("2026-03-20");
  });
  it("key by key from the form's initial state (no anchor yet) the end moves by the same days (#515)", () => {
    // Mirrors the form: the first keystroke seeds the anchor from the current start and end.
    let anchor: DateAnchor | null = null;
    let end = "2026-03-11";
    const start = "2026-03-10";
    const keys = ["", "1", "17", "17/", "17/0", "17/02", "17/02/2", "17/02/20", "17/02/202", "2026-03-17"];
    for (const v of keys) {
      const r = followTypedStart(anchor ?? anchorWithEnd(null, start, end), v, end);
      anchor = r.anchor;
      end = r.end;
    }
    expect(end).toBe("2026-03-18");
  });
});
