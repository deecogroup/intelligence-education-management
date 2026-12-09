import { afterEach, describe, expect, it } from "vitest";
import { uniqueFakePhone } from "../../../tests/e2e/fake-phone";

// Seeded guardians and fixed import-spec numbers live in 0100000000-0100099999; test phones must not.
describe("uniqueFakePhone", () => {
  const original = process.env.TEST_PARALLEL_INDEX;
  afterEach(() => {
    if (original === undefined) delete process.env.TEST_PARALLEL_INDEX;
    else process.env.TEST_PARALLEL_INDEX = original;
  });

  it("never returns a number in the seed/fixture block, for worker indices 0..9", () => {
    for (let index = 0; index <= 9; index++) {
      process.env.TEST_PARALLEL_INDEX = String(index);
      for (let i = 0; i < 2000; i++) {
        const phone = uniqueFakePhone();
        expect(phone).toMatch(/^0100\d{6}$/);
        expect(Number(phone)).toBeGreaterThanOrEqual(100_100_000);
      }
    }
  });

  it("gives different workers different blocks", () => {
    const seen = new Set<string>();
    for (let index = 0; index < 9; index++) {
      process.env.TEST_PARALLEL_INDEX = String(index);
      seen.add(uniqueFakePhone().slice(4, 5));
    }
    expect(seen.size).toBe(9);
  });
});
