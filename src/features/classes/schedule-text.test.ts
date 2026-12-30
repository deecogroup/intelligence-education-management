import { describe, expect, it } from "vitest";
import { parseScheduleText } from "./schedule-text";

const slots = (text: string) => {
  const r = parseScheduleText(text);
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r.slots.map((s) => `${s.weekday} ${s.startTime}-${s.endTime}`);
};
const reason = (text: string) => {
  const r = parseScheduleText(text);
  return r.ok ? "ok" : r.reason;
};

describe("parseScheduleText", () => {
  it("refuses a dash between days (list or range is unknown), keeping unambiguous forms", () => {
    for (const t of ["T2-T4 18:00-19:30", "T2 - T6 18:00-19:30", "T2-T4-T6 18:00-19:30", "T2-4 18:00-19:30", "Thứ hai - Thứ tư 18.30-20.00", "18:00-19:30 T2-T4"]) expect(reason(t)).toBe("dayRange");
    expect(slots("T2, T4 18:00-19:30")).toEqual(["1 18:00-19:30", "3 18:00-19:30"]);
    expect(slots("T2 18:00-19:30; T4 18:00-19:30")).toEqual(["1 18:00-19:30", "3 18:00-19:30"]);
  });
  it("reads day forms", () => {
    expect(slots("Thứ 3, Thứ 5 17h30-19h")).toEqual(["2 17:30-19:00", "4 17:30-19:00"]);
    expect(slots("Thứ hai, Thứ tư 18.30-20.00")).toEqual(["1 18:30-20:00", "3 18:30-20:00"]);
    expect(slots("Chủ nhật 8:00-10:00")).toEqual(["7 08:00-10:00"]);
    expect(slots("T7 + CN 9h-11h")).toEqual(["6 09:00-11:00", "7 09:00-11:00"]);
  });
  it("reads compact lists", () => {
    expect(slots("T2,4,6 18:00-19:30")).toEqual(["1 18:00-19:30", "3 18:00-19:30", "5 18:00-19:30"]);
    expect(slots("T246 18:00-19:30")).toEqual(["1 18:00-19:30", "3 18:00-19:30", "5 18:00-19:30"]);
    expect(slots("T2/T4/T6 18h-19h30")).toEqual(["1 18:00-19:30", "3 18:00-19:30", "5 18:00-19:30"]);
  });
  it("reads several groups", () => {
    expect(slots("T2 18:00-19:30; T7 8:00-10:00")).toEqual(["1 18:00-19:30", "6 08:00-10:00"]);
    expect(slots("T2 18:00-19:30\nT7 8:00-10:00")).toHaveLength(2);
  });
  it("accepts 'đến' between the two times", () => {
    expect(slots("T3 18:00 đến 19:30")).toEqual(["2 18:00-19:30"]);
  });
  it("flags what it cannot read", () => {
    expect(reason("")).toBe("empty");
    expect(reason("   ")).toBe("empty");
    expect(reason("18:00-19:30")).toBe("noDay");
    expect(reason("T2")).toBe("noTime");
    expect(reason("T2 18:00")).toBe("noEndTime");
    expect(reason("T2 đến T6 18:00-19:30")).toBe("dayRange");
    expect(reason("T2 -> T6 18:00-19:30")).toBe("dayRange");
    expect(reason("T2 18:00-19:30 phòng A")).toBe("leftover");
    expect(reason("T2 25:00-26:00")).toBe("leftover");
    expect(reason("T2 19:30-18:00")).toBe("invalidSlots");
    expect(reason("T2 18:00-19:30; T2 19:00-20:00")).toBe("invalidSlots");
    expect(reason("T8 18:00-19:30")).toBe("leftover");
    expect(reason("T2 18:00-19:30; T3 bất kỳ")).toBe("leftover");
  });
  it("never pairs times that are not one start and one end", () => {
    expect(reason("T2 18:00, T4 19:30")).toBe("leftover");
    expect(reason("T2 18:00 - T4 19:30")).toBe("leftover");
    expect(reason("T2 18:00, 19:30")).toBe("leftover");
    expect(reason("T2 18:00-19:30 T4")).toBe("leftover");
    expect(slots("18:00 - 19:30 T2, T4")).toEqual(["1 18:00-19:30", "3 18:00-19:30"]);
    expect(slots("T2 18:00->19:30")).toEqual(["1 18:00-19:30"]);
  });
  it("flags more than 14 slots", () => {
    const text = Array.from({ length: 8 }, (_, i) => `T${(i % 6) + 2} ${8 + i}:00-${8 + i}:30; CN ${8 + i}:00-${8 + i}:30`).join("; ");
    expect(reason(text)).toBe("tooMany");
  });
});
