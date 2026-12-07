import { describe, expect, it } from "vitest";
import { splitLevels } from "./levels";

describe("splitLevels", () => {
  it("splits on commas, semicolons and new lines and drops empty parts", () => {
    expect(splitLevels("Starters, B1;B2\n , ")).toEqual(["Starters", "B1", "B2"]);
    expect(splitLevels("")).toEqual([]);
  });
});
