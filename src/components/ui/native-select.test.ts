import { describe, expect, it } from "vitest";
import { nativeSelect } from "./native-select";

describe("nativeSelect", () => {
  it("is 44 px high on coarse pointers at every width and 40 px with a mouse from md up", () => {
    const cls = nativeSelect.split(" ");
    expect(cls).toContain("pointer-coarse:h-touch");
    expect(cls).toContain("md:h-10");
  });
});
