import { describe, expect, it } from "vitest";
import { classInputSchema, classUpdateSchema, MAX_CLASS_SIZE } from "./service";

// Input rules of the class form (issue #37): trimmed NFC code and name, whole-number limits
// (the minimum optional), 1 to 14 slots with 24-hour times, teacher and room required, no
// unknown keys (no tuition fields on class screens).
const B = "00000000-0000-4000-8000-0000000000a1";
const C = "00000000-0000-4000-8000-0000000000b2";
const T = "00000000-0000-4000-8000-0000000000c3";
const R = "00000000-0000-4000-8000-0000000000d4";
const base = {
  branchId: B,
  courseId: C,
  code: "  TN1-A ",
  name: " Tiếng  Anh  Thiếu nhi ",
  startDate: "2027-01-04",
  slots: [{ weekday: "1", startTime: "18:00", endTime: "19:30" }],
  teacherId: T,
  roomId: R,
  maxStudents: "14",
  minStudents: "",
};

describe("class input", () => {
  it("normalises text, coerces numbers and empties the minimum", () => {
    expect(classInputSchema.parse(base)).toMatchObject({
      code: "TN1-A",
      name: "Tiếng Anh Thiếu nhi",
      slots: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }],
      maxStudents: 14,
      minStudents: null,
    });
    expect(classInputSchema.parse({ ...base, minStudents: "6" }).minStudents).toBe(6);
  });

  it.each([
    ["code", ""],
    ["name", "   "],
    ["startDate", "2027-02-30"],
    ["maxStudents", "0"],
    ["maxStudents", "12.5"],
    ["maxStudents", String(MAX_CLASS_SIZE + 1)],
    ["minStudents", "0"],
    ["teacherId", ""],
    ["roomId", null],
    ["slots", []],
  ])("refuses %s = %j", (key, value) => {
    expect(classInputSchema.safeParse({ ...base, [key]: value }).success).toBe(false);
  });

  it("schedule later (#145): teacher and room may be left out, and only then", () => {
    const later = { ...base, scheduleLater: true, teacherId: "", roomId: null };
    expect(classInputSchema.parse(later)).toMatchObject({ scheduleLater: true, teacherId: null, roomId: null });
    expect(classInputSchema.parse({ ...base, scheduleLater: true, teacherId: undefined, roomId: undefined })).toMatchObject({ teacherId: null, roomId: null });
    expect(classInputSchema.parse(base).scheduleLater).toBe(false);
    expect(classInputSchema.safeParse({ ...base, scheduleLater: false, teacherId: null }).success).toBe(false);
    expect(classInputSchema.safeParse({ ...later, teacherId: "not-an-id" }).success).toBe(false);
    // An update takes null: the service decides by whether the class is unscheduled.
    const rest: Record<string, unknown> = { ...base, teacherId: "", roomId: null };
    delete rest.branchId;
    delete rest.courseId;
    expect(classUpdateSchema.safeParse({ ...rest, id: C, version: 1, status: "planned" }).success).toBe(true);
  });

  it("refuses bad slot values and more than 14 slots", () => {
    for (const slot of [{ weekday: 0, startTime: "18:00", endTime: "19:00" }, { weekday: 8, startTime: "18:00", endTime: "19:00" }, { weekday: 1, startTime: "6pm", endTime: "19:00" }, { weekday: 1, startTime: "18:00", endTime: "24:00" }]) {
      expect(classInputSchema.safeParse({ ...base, slots: [slot] }).success).toBe(false);
    }
    const many = Array.from({ length: 15 }, (_, i) => ({ weekday: (i % 7) + 1, startTime: `0${i % 7}:00`.slice(-5), endTime: "23:00" }));
    expect(classInputSchema.safeParse({ ...base, slots: many }).success).toBe(false);
  });

  it("refuses unknown keys such as a fee", () => {
    expect(classInputSchema.safeParse({ ...base, feeVnd: 1_000_000 }).success).toBe(false);
  });

  it("updates need id, version and a known status, and never take branch or course", () => {
    const rest: Record<string, unknown> = { ...base };
    delete rest.branchId;
    delete rest.courseId;
    const update = { ...rest, id: C, version: 1, status: "open" };
    expect(classUpdateSchema.safeParse(update).success).toBe(true);
    expect(classUpdateSchema.safeParse({ ...update, status: "running" }).success).toBe(false);
    expect(classUpdateSchema.safeParse({ ...update, branchId: B }).success).toBe(false);
  });
});
