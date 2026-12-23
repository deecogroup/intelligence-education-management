import { describe, expect, it } from "vitest";
import { noticeDefaultOn, noticeFields } from "./class-notice";

describe("the tell-the-families box (#399 item 7, defaults row 414)", () => {
  const defaults = { teacher: false, room: true, schedule: true };

  it("only teacher, room, timetable and start date count, in the form's order", () => {
    expect(noticeFields(["name", "startDate", "roomId", "maxSize", "teacherId", "pattern"])).toEqual(["teacherId", "roomId", "pattern", "startDate"]);
    expect(noticeFields(["name", "maxSize"])).toEqual([]);
  });

  it("is ticked when every changed part is ticked by default", () => {
    expect(noticeDefaultOn(["roomId"], defaults)).toBe(true);
    expect(noticeDefaultOn(["pattern", "startDate"], defaults)).toBe(true);
    expect(noticeDefaultOn(["teacherId"], defaults)).toBe(false);
    expect(noticeDefaultOn(["teacherId", "roomId"], defaults)).toBe(false);
    expect(noticeDefaultOn([], defaults)).toBe(false);
  });

  it("follows the center's settings", () => {
    expect(noticeDefaultOn(["teacherId", "roomId"], { ...defaults, teacher: true })).toBe(true);
    expect(noticeDefaultOn(["startDate"], { ...defaults, schedule: false })).toBe(false);
  });
});
