import { describe, expect, it } from "vitest";
import { updateFollowUpTaskSchema } from "./service";

const ID = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";

describe("updateFollowUpTaskSchema (#118 AC4)", () => {
  it("trims the outcome and collapses whitespace", () => {
    const p = updateFollowUpTaskSchema.parse({ id: ID, version: "2", outcome: "  Hẹn  đóng\n cuối tuần  " });
    expect(p.outcome).toBe("Hẹn đóng cuối tuần");
    expect(p.version).toBe(2);
  });
  it("accepts at most 1000 characters of outcome", () => {
    expect(updateFollowUpTaskSchema.safeParse({ id: ID, version: 1, outcome: "a".repeat(1000) }).success).toBe(true);
    expect(updateFollowUpTaskSchema.safeParse({ id: ID, version: 1, outcome: "a".repeat(1001) }).success).toBe(false);
  });
  it("refuses unknown keys: a salesperson cannot send a status or a due date", () => {
    expect(updateFollowUpTaskSchema.safeParse({ id: ID, version: 1, status: "closed" }).success).toBe(false);
    expect(updateFollowUpTaskSchema.safeParse({ id: ID, version: 1, dueOn: "2026-12-31" }).success).toBe(false);
  });
  it("takes a null assignee (unassign) but not a malformed one", () => {
    expect(updateFollowUpTaskSchema.safeParse({ id: ID, version: 1, assignedUserId: null }).success).toBe(true);
    expect(updateFollowUpTaskSchema.safeParse({ id: ID, version: 1, assignedUserId: "nope" }).success).toBe(false);
  });
});
