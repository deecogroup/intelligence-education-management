import { encode } from "uqr";
import { describe, expect, it } from "vitest";
import { qrPath } from "./qr";

describe("qrPath", () => {
  it("draws exactly the dark modules, with a quiet zone", () => {
    const text = "https://mau.example/zalo#LK-DEMA-DEMA-DEMA";
    const { size, path } = qrPath(text);
    const expected = encode(text, { ecc: "M", border: 4 }).data;
    const drawn = expected.map((row) => row.map(() => false));
    for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      for (let i = 0; i < Number(m[3]); i++) drawn[Number(m[2])][Number(m[1]) + i] = true;
    }
    expect(size).toBe(expected.length);
    expect(drawn).toEqual(expected);
    expect(drawn[3].some(Boolean)).toBe(false);
  });
});
