import { describe, expect, it } from "vitest";
import { displayFieldValue } from "./display";

describe("displayFieldValue", () => {
  it("shows a date as dd/mm/yyyy, a number with the Vietnamese decimal comma, text and a list label as they are", () => {
    expect(displayFieldValue({ type: "date", value: "2026-09-05" })).toBe("05/09/2026");
    expect(displayFieldValue({ type: "number", value: 2 })).toBe("2");
    expect(displayFieldValue({ type: "number", value: 1.5 })).toBe("1,5");
    expect(displayFieldValue({ type: "text", value: "Bin" })).toBe("Bin");
    expect(displayFieldValue({ type: "list", value: "Sáng" })).toBe("Sáng");
  });

  it("gives an empty text for no value", () => {
    expect(displayFieldValue({ type: "text", value: null })).toBe("");
    expect(displayFieldValue({ type: "date", value: "" })).toBe("");
  });
});
