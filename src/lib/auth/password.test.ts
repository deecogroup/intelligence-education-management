import { hash, parseOptions } from "@node-rs/argon2";
import { describe, expect, it } from "vitest";
import { ARGON2_PARAMS, hashPassword, isAcceptablePassword, needsRehash, verifyPassword } from "./password";

const PASSWORD = "MatKhauThu#2026";

describe("password hashing (0004 §3)", () => {
  it("uses argon2id with 19 MiB, 2 passes, parallelism 1", async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    const o = parseOptions(stored);
    expect([o.memoryCost, o.timeCost, o.parallelism]).toEqual([19456, 2, 1]);
    expect(stored).not.toContain(PASSWORD);
    expect(ARGON2_PARAMS).toMatchObject({ memoryCost: 19456, timeCost: 2, parallelism: 1 });
  });

  it("salts every hash", async () => {
    expect(await hashPassword(PASSWORD)).not.toBe(await hashPassword(PASSWORD));
  });

  it("verifies the right password and refuses a wrong one", async () => {
    const stored = await hashPassword(PASSWORD);
    expect(await verifyPassword(stored, PASSWORD)).toEqual({ ok: true, needsRehash: false });
    expect(await verifyPassword(stored, "matkhauthu#2026")).toEqual({ ok: false, needsRehash: false });
  });

  it("asks for a re-hash when the stored settings are outdated, only after a correct password", async () => {
    const old = await hash(PASSWORD, { memoryCost: 4096, timeCost: 3, parallelism: 1 });
    expect(needsRehash(old)).toBe(true);
    expect(await verifyPassword(old, PASSWORD)).toEqual({ ok: true, needsRehash: true });
    expect(await verifyPassword(old, "sai-mat-khau")).toEqual({ ok: false, needsRehash: false });
    expect(needsRehash(await hashPassword(PASSWORD))).toBe(false);
    expect(needsRehash("not a hash")).toBe(true);
  });

  it("verifies unknown accounts against a dummy hash and always refuses", async () => {
    expect(await verifyPassword(null, PASSWORD)).toEqual({ ok: false, needsRehash: false });
    expect(await verifyPassword(null, "")).toEqual({ ok: false, needsRehash: false });
  });

  it("takes comparable time for unknown and known accounts (dummy hash)", async () => {
    const stored = await hashPassword(PASSWORD);
    await verifyPassword(null, "warm-up");
    const time = async (fn: () => Promise<unknown>) => {
      const start = performance.now();
      for (let i = 0; i < 3; i++) await fn();
      return performance.now() - start;
    };
    const known = await time(() => verifyPassword(stored, "sai-mat-khau"));
    const unknown = await time(() => verifyPassword(null, "sai-mat-khau"));
    // Same argon2 work either way; generous bounds keep this stable on busy CI machines.
    expect(unknown).toBeGreaterThan(known / 4);
    expect(unknown).toBeLessThan(known * 4);
  });

  it("treats a malformed stored hash as a wrong password", async () => {
    expect(await verifyPassword("$argon2id$garbage", PASSWORD)).toEqual({ ok: false, needsRehash: false });
  });

  it("accepts new passwords of 10 to 128 characters, no composition rules", () => {
    expect(isAcceptablePassword("a".repeat(9))).toBe(false);
    expect(isAcceptablePassword("a".repeat(10))).toBe(true);
    expect(isAcceptablePassword("mật khẩu dài")).toBe(true);
    expect(isAcceptablePassword("a".repeat(128))).toBe(true);
    expect(isAcceptablePassword("a".repeat(129))).toBe(false);
  });
});
