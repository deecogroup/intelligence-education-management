import { describe, expect, it } from "vitest";
import { sliceWithTruncation } from "./page";

describe("sliceWithTruncation", () => {
  it("flags and trims when one row more than max came back", () => {
    expect(sliceWithTruncation([1, 2, 3], 2)).toEqual({ page: [1, 2], truncated: true });
  });
  it("does not flag exactly max rows or fewer", () => {
    expect(sliceWithTruncation([1, 2], 2)).toEqual({ page: [1, 2], truncated: false });
    expect(sliceWithTruncation([], 2)).toEqual({ page: [], truncated: false });
  });
});
