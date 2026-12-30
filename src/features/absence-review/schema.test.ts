import { describe, expect, it } from "vitest";
import { fieldErrors } from "@/features/students/schemas";
import { dismissReviewSchema, recordFromReviewSchema } from "./schema";

const ID = "00000000-0000-4000-8000-000000000001";
const conversation = { ref: { kind: "conversation", id: ID }, version: 1, messageIds: [] };
const messages = { ref: { kind: "messages", guardianId: ID }, version: null, messageIds: [ID] };
const record = { ...conversation, studentId: ID, fromDate: "2026-01-05", toDate: "", reason: "sick", note: "" };
const errors = (r: ReturnType<typeof recordFromReviewSchema.safeParse>) => (r.success ? {} : fieldErrors(r.error));

describe("record", () => {
  it("takes an empty end date as one day", () => {
    expect(recordFromReviewSchema.parse(record)).toMatchObject({ toDate: "2026-01-05", note: "" });
  });

  it("asks for the child, the date and the reason, and a note with 'other'", () => {
    expect(errors(recordFromReviewSchema.safeParse({ ...record, studentId: undefined, fromDate: "", reason: undefined }))).toEqual({
      studentId: "validation.required",
      fromDate: "validation.required",
      reason: "validation.required",
    });
    expect(errors(recordFromReviewSchema.safeParse({ ...record, reason: "other", note: " " }))).toEqual({ note: "validation.required" });
  });

  it("needs the version of a conversation and the messages of a parent", () => {
    expect(recordFromReviewSchema.safeParse({ ...record, version: null }).success).toBe(false);
    expect(recordFromReviewSchema.safeParse({ ...record, ...messages }).success).toBe(true);
    expect(recordFromReviewSchema.safeParse({ ...record, ...messages, messageIds: [] }).success).toBe(false);
    expect(recordFromReviewSchema.safeParse({ ...record, extra: 1 }).success).toBe(false);
  });
});

describe("dismiss", () => {
  it("requires a note for a conversation only, of at most 500 characters", () => {
    expect(dismissReviewSchema.safeParse(conversation).success).toBe(false);
    expect(dismissReviewSchema.safeParse({ ...conversation, note: "  " }).success).toBe(false);
    expect(dismissReviewSchema.parse({ ...conversation, note: "  đã  gọi " })).toMatchObject({ note: "đã gọi" });
    expect(dismissReviewSchema.safeParse(messages).success).toBe(true);
    expect(dismissReviewSchema.safeParse({ ...messages, note: "a".repeat(501) }).success).toBe(false);
  });
});
