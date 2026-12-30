// The simulator of incoming Zalo messages (ADR 0028 §7, /dev/zalo-inbound): Zalo-shaped events from `sim-` senders,
// read by the same parser as the webhook. Server only. Not found in production.
import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";

/** Development, test and staging. */
export const simulatorOpen = () => env().DEPLOY_ENV !== "production";

export const SIM_PREFIX = "sim-";
export const UNKNOWN_SENDER = "sim-unknown";
export const simSenderOf = (guardianId: string) => `${SIM_PREFIX}${guardianId}`;

/** A quick reply with a child id that is not one. */
export const BROKEN_QUICK_REPLY = "#iem/absence/1?student=khong-hop-le";

/** The center is the page's own, never an Official Account id. */
const SIM_OA = "sim-oa";
const simulatedId = () => `${SIM_PREFIX}${randomUUID()}`;

export function simulatedFollowEvent(senderId: string, type: "follow" | "unfollow") {
  return { app_id: "sim", event_name: type, timestamp: String(Date.now()), oa_id: SIM_OA, follower: { id: senderId } };
}

export function simulatedContactEvent(senderId: string, phone: string) {
  return {
    app_id: "sim",
    event_name: "user_submit_info",
    timestamp: String(Date.now()),
    sender: { id: senderId },
    recipient: { id: SIM_OA },
    // Zalo sends what the person filled in: the parser keeps the number only.
    info: { phone, name: "Tên thử" },
    message: { msg_id: simulatedId() },
  };
}

export function simulatedEvent(senderId: string, message: { kind: "text" | "picture"; text?: string }) {
  return {
    app_id: "sim",
    event_name: message.kind === "picture" ? "user_send_image" : "user_send_text",
    timestamp: String(Date.now()),
    sender: { id: senderId },
    recipient: { id: SIM_OA },
    message: {
      msg_id: simulatedId(),
      ...(message.text !== undefined && { text: message.text }),
      // Zalo sends the file's address: the parser must not keep it.
      ...(message.kind === "picture" && { attachments: [{ type: "image", payload: { url: "https://example.invalid/anh.jpg" } }] }),
    },
  };
}
