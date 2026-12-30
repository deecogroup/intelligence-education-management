import { describe, expect, it } from "vitest";
import { MESSAGE_TYPES } from "@/db/schema";
import { offeredMessageTypes } from "./absence-messages-flag";

describe("offeredMessageTypes", () => {
  it("offers the absence question only with the feature on", () => {
    expect(offeredMessageTypes(MESSAGE_TYPES, true)).toEqual([...MESSAGE_TYPES]);
    expect(offeredMessageTypes(MESSAGE_TYPES, false)).toEqual(MESSAGE_TYPES.filter((t) => t !== "absence_follow_up"));
  });
});
