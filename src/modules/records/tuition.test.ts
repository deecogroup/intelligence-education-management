import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "@/db/schema";
import { canSeeTuition } from "./tuition";

describe("canSeeTuition", () => {
  it("follows roles.md: teacher, HR and no role are denied", () => {
    const allowed = STAFF_ROLES.filter((r) => canSeeTuition(r));
    expect(allowed).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    expect(canSeeTuition(null)).toBe(false);
  });
});
