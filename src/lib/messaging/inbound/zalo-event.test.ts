import { describe, expect, it } from "vitest";
import { MAX_BODY_LENGTH, parseZaloEvent } from "./zalo-event";

const event = (over: Record<string, unknown> = {}, message: Record<string, unknown> = { msg_id: "m1", text: "Xin chào" }) => ({
  app_id: "fake-app",
  event_name: "user_send_text",
  timestamp: "1700000000000",
  sender: { id: "sim-user" },
  recipient: { id: "fake-oa" },
  message,
  ...over,
});

const messageOf = (raw: unknown) => {
  const parsed = parseZaloEvent(raw);
  if (parsed.kind !== "message") throw new Error(parsed.kind);
  return parsed.message;
};

describe("parseZaloEvent", () => {
  it("reads a text message", () => {
    expect(parseZaloEvent(event())).toEqual({
      kind: "message",
      accountId: "fake-oa",
      message: { externalId: "m1", senderId: "sim-user", sentAt: new Date(1_700_000_000_000), content: { type: "text", text: "Xin chào" } },
    });
  });

  it("keeps only the caption of a picture, and nothing of the attachment", () => {
    const message = messageOf(event({ event_name: "user_send_image" }, { msg_id: "m2", text: "ảnh", attachments: [{ payload: { url: "https://example.invalid/a.jpg" } }] }));
    expect(message.content).toEqual({ type: "unsupported", event: "user_send_image", caption: "ảnh" });
    expect(JSON.stringify(message)).not.toContain("example.invalid");
    for (const name of ["user_send_sticker", "user_send_file", "user_send_audio", "user_send_location"]) {
      expect(messageOf(event({ event_name: name }, { msg_id: "m" })).content).toEqual({ type: "unsupported", event: name, caption: null });
    }
  });

  it("removes NUL and cuts long text by characters", () => {
    expect(messageOf(event({}, { msg_id: "m", text: "a\u0000b" })).content).toEqual({ type: "text", text: "ab" });
    const long = messageOf(event({}, { msg_id: "m", text: "😀".repeat(MAX_BODY_LENGTH + 5) })).content;
    expect(long.type === "text" && Array.from(long.text).length).toBe(MAX_BODY_LENGTH);
    expect(messageOf(event({}, { msg_id: "m", text: "\u0000 " })).content).toEqual({ type: "unsupported", event: "user_send_text", caption: null });
  });

  it("leaves a missing or unusable message id and time empty", () => {
    expect(messageOf(event({ timestamp: undefined }, { text: "a" }))).toMatchObject({ externalId: null, sentAt: null });
    expect(messageOf(event({ timestamp: "abc" }, { msg_id: "x".repeat(201), text: "a" }))).toMatchObject({ externalId: null, sentAt: null });
  });

  it("ignores events a person did not send", () => {
    for (const event_name of ["oa_send_text", "follow", "unfollow", "user_seen_message"]) {
      expect(parseZaloEvent({ event_name })).toEqual({ kind: "ignored", event: event_name });
    }
  });

  it("reads follow and unfollow", () => {
    for (const type of ["follow", "unfollow"] as const) {
      expect(parseZaloEvent({ event_name: type, oa_id: "fake-oa", follower: { id: "sim-user" }, timestamp: "1700000000000" })).toEqual({
        kind: "follow",
        accountId: "fake-oa",
        follow: { senderId: "sim-user", type, at: new Date(1_700_000_000_000) },
      });
    }
  });

  it("reads a shared phone number and nothing else of what the person filled in", () => {
    const raw = event({ event_name: "user_submit_info", info: { phone: 84100000001, name: "Tên (FAKE)", address: "Địa chỉ (FAKE)" }, message: undefined });
    const parsed = parseZaloEvent(raw);
    expect(parsed).toEqual({
      kind: "contact",
      accountId: "fake-oa",
      contact: { externalId: null, senderId: "sim-user", sentAt: new Date(1_700_000_000_000), phone: "84100000001" },
    });
    expect(JSON.stringify(parsed)).not.toContain("FAKE");
  });

  it("ignores a follow or shared phone it cannot read", () => {
    for (const raw of [
      { event_name: "follow", oa_id: "fake-oa" },
      { event_name: "follow", follower: { id: "sim-user" } },
      { event_name: "unfollow", oa_id: "fake-oa", follower: { id: "a b" } },
      event({ event_name: "user_submit_info" }),
      event({ event_name: "user_submit_info", info: { phone: " " } }),
      event({ event_name: "user_submit_info", info: { phone: "0100000001" }, sender: {} }),
    ]) {
      expect(parseZaloEvent(raw), JSON.stringify(raw)).toEqual({ kind: "ignored", event: (raw as { event_name: string }).event_name });
    }
  });

  it("refuses what cannot be read", () => {
    for (const raw of [null, 1, "x", [], {}, { event_name: "BAD NAME" }, event({ sender: {} }), event({ recipient: undefined }), event({ sender: { id: "a b" } }), event({ sender: { id: "x".repeat(101) } }), event({ message: "x" })]) {
      expect(parseZaloEvent(raw), JSON.stringify(raw)).toEqual({ kind: "invalid" });
    }
  });
});
