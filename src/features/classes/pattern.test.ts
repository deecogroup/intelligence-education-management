import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { formatPattern, isTime, samePattern, slotProblems, sortSlots, toHhMm, type Slot } from "./pattern";

// Weekly pattern rules of the class form (issue #37 AC3, AC8): end after start, no overlapping
// slots of one class on the same day (back to back is fine), and the list summary
// "T2, T4 18:00–19:30" with the glossary's short weekday names.
const s = (weekday: number, startTime: string, endTime: string): Slot => ({ weekday, startTime, endTime });
const short = (d: number) => vi.classes.weekdayShort[String(d) as keyof typeof vi.classes.weekdayShort];

describe("slot checks", () => {
  it("accepts a normal pattern and back-to-back slots", () => {
    expect(slotProblems([s(1, "18:00", "19:30"), s(3, "18:00", "19:30")])).toEqual([]);
    expect(slotProblems([s(6, "08:00", "09:30"), s(6, "09:30", "11:00")])).toEqual([]);
  });

  it("refuses an end that is not after the start", () => {
    expect(slotProblems([s(1, "19:30", "18:00")])).toEqual([{ index: 0, code: "classes.slot_end_before_start" }]);
    expect(slotProblems([s(2, "18:00", "18:00")])).toEqual([{ index: 0, code: "classes.slot_end_before_start" }]);
  });

  it("refuses slots that overlap on the same day, naming the earlier slot", () => {
    expect(slotProblems([s(2, "18:00", "19:30"), s(4, "18:00", "19:30"), s(2, "19:00", "20:00")])).toEqual([
      { index: 2, code: "classes.slots_overlap", other: 0 },
    ]);
    // The same slot twice, and one slot inside another.
    expect(slotProblems([s(5, "17:30", "19:00"), s(5, "17:30", "19:00")])).toEqual([{ index: 1, code: "classes.slots_overlap", other: 0 }]);
    expect(slotProblems([s(5, "08:00", "12:00"), s(5, "09:00", "10:00")])).toEqual([{ index: 1, code: "classes.slots_overlap", other: 0 }]);
  });

  it("does not count a slot that is itself invalid as an overlap", () => {
    expect(slotProblems([s(1, "20:00", "18:00"), s(1, "18:30", "19:00")])).toEqual([{ index: 0, code: "classes.slot_end_before_start" }]);
  });

  it("knows 24-hour HH:mm times and trims database seconds", () => {
    expect(["00:00", "08:05", "23:59"].every(isTime)).toBe(true);
    expect(["24:00", "8:05", "18:60", "18:00:00", ""].some(isTime)).toBe(false);
    expect(toHhMm("18:00:00")).toBe("18:00");
    expect(toHhMm("07:30")).toBe("07:30");
  });

  it("compares patterns as sets and sorts by weekday then start", () => {
    expect(samePattern([s(3, "18:00", "19:30"), s(1, "18:00:00", "19:30:00")], [s(1, "18:00", "19:30"), s(3, "18:00", "19:30")])).toBe(true);
    expect(samePattern([s(1, "18:00", "19:30")], [s(1, "18:00", "20:00")])).toBe(false);
    expect(samePattern([s(1, "18:00", "19:30")], [s(1, "18:00", "19:30"), s(2, "18:00", "19:30")])).toBe(false);
    expect(sortSlots([s(3, "08:00", "09:00"), s(1, "18:00", "19:00"), s(1, "08:00", "09:00")])).toEqual([
      s(1, "08:00", "09:00"),
      s(1, "18:00", "19:00"),
      s(3, "08:00", "09:00"),
    ]);
  });
});

describe("pattern summary", () => {
  it("groups days with the same times: T2, T4 18:00–19:30", () => {
    expect(formatPattern([s(3, "18:00", "19:30"), s(1, "18:00:00", "19:30:00")], short)).toBe("T2, T4 18:00–19:30");
  });

  it("lists different times as separate groups in day order, Sunday as CN", () => {
    expect(formatPattern([s(6, "08:00", "10:00"), s(2, "18:00", "19:30"), s(7, "08:00", "10:00")], short)).toBe("T3 18:00–19:30; T7, CN 08:00–10:00");
  });

  it("is empty for no slots", () => {
    expect(formatPattern([], short)).toBe("");
  });
});
