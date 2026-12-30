import { describe, expect, it } from "vitest";
import { storedFields } from "./store";

describe("storedFields (ADR 0027 §5)", () => {
  it("text: received when matched, to review when not", () => {
    expect(storedFields({ type: "text", text: "a" }, true)).toEqual({ body: "a", payload: null, status: "received" });
    expect(storedFields({ type: "text", text: "a" }, false)).toEqual({ body: "a", payload: null, status: "needs_review" });
  });

  it("quick reply: the parsed payload, no body", () => {
    const content = { type: "text" as const, text: "#iem/absence/1?reason=travel" };
    const payload = { kind: "absence", version: 1, reason: "travel" };
    expect(storedFields(content, true)).toEqual({ body: null, payload, status: "received" });
    expect(storedFields(content, false)).toEqual({ body: null, payload, status: "needs_review" });
  });

  it("a quick reply that does not parse keeps the text and is reviewed", () => {
    for (const matched of [true, false]) {
      expect(storedFields({ type: "text", text: "#iem/x" }, matched)).toEqual({ body: "#iem/x", payload: null, status: "needs_review" });
    }
  });

  it("anything else keeps its caption and event name, and is reviewed", () => {
    expect(storedFields({ type: "unsupported", event: "user_send_image", caption: null }, true)).toEqual({
      body: null,
      payload: { kind: "unsupported", event: "user_send_image" },
      status: "needs_review",
    });
  });
});
