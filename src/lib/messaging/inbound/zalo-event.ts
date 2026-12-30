// Reads a Zalo webhook event into the message we store (ADR 0027 §5 and §8; the event shapes are *unverified*).
// Pure: the webhook and the simulator use the same function. Only what is kept is read: no attachment or its
// address, no profile name or picture, and the raw event is never passed on.

/** What a person sent. `unsupported` = a picture, sticker, file, voice or location (and link, GIF). */
export type IncomingContent =
  | { type: "text"; text: string }
  | { type: "unsupported"; event: string; caption: string | null };

export type IncomingMessage = {
  /** Zalo's message id; null when the event has none (the webhook then uses a hash of the body). */
  externalId: string | null;
  /** The sender's Zalo user id at this Official Account. */
  senderId: string;
  /** The event's own time; null when missing or not a time. */
  sentAt: Date | null;
  content: IncomingContent;
};

export type ParsedZaloEvent =
  | { kind: "message"; accountId: string; message: IncomingMessage }
  | { kind: "ignored"; event: string }
  | { kind: "invalid" };

const UNSUPPORTED_EVENTS: ReadonlySet<string> = new Set([
  "user_send_image",
  "user_send_sticker",
  "user_send_file",
  "user_send_audio",
  "user_send_location",
  "user_send_link",
  "user_send_gif",
]);

/** The longest text stored (inbound_message.body). */
export const MAX_BODY_LENGTH = 5000;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const EVENT_NAME = /^[a-z0-9_]{1,60}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Without NUL (Postgres refuses it), cut to `MAX_BODY_LENGTH` characters; null when nothing is left. */
function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replaceAll("\u0000", "");
  if (text.trim() === "") return null;
  // Code points, as Postgres counts characters.
  return text.length <= MAX_BODY_LENGTH ? text : Array.from(text).slice(0, MAX_BODY_LENGTH).join("");
}

function eventTime(value: unknown): Date | null {
  const ms = typeof value === "number" ? value : typeof value === "string" && /^[0-9]{1,15}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseZaloEvent(raw: unknown): ParsedZaloEvent {
  if (!isObject(raw)) return { kind: "invalid" };
  const event = raw.event_name;
  if (typeof event !== "string" || !EVENT_NAME.test(event)) return { kind: "invalid" };
  const unsupported = UNSUPPORTED_EVENTS.has(event);
  if (event !== "user_send_text" && !unsupported) return { kind: "ignored", event };

  const { sender, recipient, message } = raw;
  if (!isObject(sender) || !isObject(recipient) || !isObject(message)) return { kind: "invalid" };
  const senderId = sender.id;
  const accountId = recipient.id;
  if (typeof senderId !== "string" || !ID.test(senderId) || typeof accountId !== "string" || !ID.test(accountId)) return { kind: "invalid" };

  const msgId = typeof message.msg_id === "string" ? message.msg_id.replaceAll("\u0000", "") : "";
  const text = cleanText(message.text);
  return {
    kind: "message",
    accountId,
    message: {
      externalId: msgId.length >= 1 && msgId.length <= 200 ? msgId : null,
      senderId,
      sentAt: eventTime(raw.timestamp),
      // A text event with no text left has nothing to store but the fact that something came.
      content: !unsupported && text !== null ? { type: "text", text } : { type: "unsupported", event, caption: text },
    },
  };
}
