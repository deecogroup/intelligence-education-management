import { afterEach, describe, expect, it } from "vitest";
import type { Tx } from "@/db";
import { clearStaffLinkMinters, mintStaffLink, registerStaffLinkMinter } from "./minters";

const tx = {} as Tx;

afterEach(() => clearStaffLinkMinters());

describe("staff link minters", () => {
  it("returns null for a type without a minter", async () => {
    expect(await mintStaffLink("password_reset", "id", tx)).toBeNull();
  });

  it("runs the registered minter with the message id and transaction", async () => {
    let seen: unknown[] = [];
    registerStaffLinkMinter("password_reset", async (id, t) => {
      seen = [id, t];
      return { link: "https://example.test/x", validity: "60 phút" };
    });
    expect(await mintStaffLink("password_reset", "m1", tx)).toEqual({ link: "https://example.test/x", validity: "60 phút" });
    expect(seen).toEqual(["m1", tx]);
    expect(await mintStaffLink("staff_invitation", "m1", tx)).toBeNull();
  });

  it("refuses a second minter for one type", () => {
    registerStaffLinkMinter("password_reset", async () => ({ link: "a", validity: "b" }));
    expect(() => registerStaffLinkMinter("password_reset", async () => ({ link: "a", validity: "b" }))).toThrow(/already registered/);
  });
});
