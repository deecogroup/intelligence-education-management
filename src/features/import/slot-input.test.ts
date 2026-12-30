import { describe, expect, it } from "vitest";
import { normalizeTime, slotsFromEditor } from "./slot-input";

describe("slot input", () => {
  it.each([
    ["18:00", "18:00"],
    ["8:00", "08:00"],
    ["18h30", "18:30"],
    ["18.30", "18:30"],
    [" 7:05 ", "07:05"],
  ])("reads %s as %s", (text, out) => expect(normalizeTime(text)).toBe(out));

  it.each(["", "24:00", "18:60", "18", "6pm", "18:0"])("refuses %j", (text) => expect(normalizeTime(text)).toBeNull());

  it("turns the editor's rows into slots", () => {
    expect(
      slotsFromEditor([
        { weekday: "1", start: "18:00", end: "19:30" },
        { weekday: "3", start: "8h", end: "9:30" },
      ]),
    ).toBeNull();
    expect(
      slotsFromEditor([
        { weekday: "1", start: "18:00", end: "19:30" },
        { weekday: "7", start: "8:00", end: "9h30" },
      ]),
    ).toEqual([
      { weekday: 1, startTime: "18:00", endTime: "19:30" },
      { weekday: 7, startTime: "08:00", endTime: "09:30" },
    ]);
  });

  it("refuses no rows and a lesson that ends before it starts", () => {
    expect(slotsFromEditor([])).toBeNull();
    expect(slotsFromEditor([{ weekday: "2", start: "19:30", end: "18:00" }])).toBeNull();
    expect(slotsFromEditor([{ weekday: "2", start: "18:00", end: "18:00" }])).toBeNull();
  });
});
