import { describe, expect, it } from "vitest";
import { markFor } from "./service";

// ADR 0031 section 9, first match wins.
describe("markFor (#699)", () => {
  it.each([
    ["empty note, stored mark, claim", true, "", true, { value: false, isNew: false }],
    ["blank note", false, "  ", true, { value: false, isNew: false }],
    ["no note", true, null, true, { value: false, isNew: false }],
    ["stored mark stays whatever the form sends", true, "Mẫu", false, { value: true, isNew: false }],
    ["new claim needs the check", false, "Mẫu", true, { value: true, isNew: true }],
    ["hand-typed note", false, "Mẫu", false, { value: false, isNew: false }],
  ] as const)("%s", (_n, stored, note, claimed, expected) => {
    expect(markFor(stored, note, claimed)).toEqual(expected);
  });
});
