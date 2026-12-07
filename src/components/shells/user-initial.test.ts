import { describe, expect, it } from "vitest";
import { userInitial } from "./user-initial";

describe("userInitial", () => {
  it("uses the first letter of the given name (last word)", () => {
    expect(userInitial("Nguyễn Văn an")).toBe("A");
    expect(userInitial("Trần Thị Ánh")).toBe("Á");
  });

  it("skips the sample-data marker and punctuation-only words", () => {
    expect(userInitial("Lê Thị Hoa (Mẫu)")).toBe("H");
    expect(userInitial("Phạm Minh  -  ")).toBe("M");
  });

  it("is undefined when there is no letter", () => {
    expect(userInitial(undefined)).toBeUndefined();
    expect(userInitial("")).toBeUndefined();
    expect(userInitial("(123)")).toBeUndefined();
  });
});
