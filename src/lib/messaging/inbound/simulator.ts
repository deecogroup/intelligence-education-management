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

export function simulatedEvent(senderId: string, message: { kind: "text" | "picture"; text?: string }) {
  return {
    app_id: "sim",
    event_name: message.kind === "picture" ? "user_send_image" : "user_send_text",
    timestamp: String(Date.now()),
    sender: { id: senderId },
    // The center is the page's own, never an Official Account id.
    recipient: { id: "sim-oa" },
    message: {
      msg_id: `${SIM_PREFIX}${randomUUID()}`,
      ...(message.text !== undefined && { text: message.text }),
      // Zalo sends the file's address: the parser must not keep it.
      ...(message.kind === "picture" && { attachments: [{ type: "image", payload: { url: "https://example.invalid/anh.jpg" } }] }),
    },
  };
}
