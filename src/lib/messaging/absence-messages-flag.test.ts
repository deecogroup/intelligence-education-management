import { describe, expect, it } from "vitest";
import { MESSAGE_TYPES } from "@/db/schema";
import { offeredMessageTypes } from "./absence-messages-flag";

describe("offeredMessageTypes", () => {
  it("offers the absence question only with the feature on", () => {
    expect(offeredMessageTypes(MESSAGE_TYPES, true, true)).toEqual([...MESSAGE_TYPES]);
    expect(offeredMessageTypes(MESSAGE_TYPES, false, true)).toEqual(MESSAGE_TYPES.filter((t) => t !== "absence_follow_up"));
  });

  it("offers the Zalo invitation only with Zalo linking on (#137)", () => {
    expect(offeredMessageTypes(MESSAGE_TYPES, true, false)).toEqual(MESSAGE_TYPES.filter((t) => t !== "zalo_follow_invite"));
  });
});
