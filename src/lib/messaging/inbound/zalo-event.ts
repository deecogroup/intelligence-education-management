// Reads a Zalo webhook event into the message we store (ADR 0028 §5 and §8; the event shapes are *unverified*).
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

/** A person followed or unfollowed the Official Account (ADR 0029 §4). */
export type IncomingFollow = { senderId: string; type: "follow" | "unfollow"; at: Date | null };

/** A person shared a phone number (ADR 0029 §3). The name and address Zalo may send with it are never read. */
export type IncomingContact = { externalId: string | null; senderId: string; sentAt: Date | null; phone: string };

export const CONTACT_EVENT = "user_submit_info";

export type ParsedZaloEvent =
  | { kind: "message"; accountId: string; message: IncomingMessage }
  | { kind: "follow"; accountId: string; follow: IncomingFollow }
  | { kind: "contact"; accountId: string; contact: IncomingContact }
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

const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

function messageId(message: unknown): string | null {
  const id = isObject(message) && typeof message.msg_id === "string" ? message.msg_id.replaceAll("\u0000", "") : "";
  return id.length >= 1 && id.length <= 200 ? id : null;
}

/** An event that cannot be read is ignored, as every event we do not handle (ADR 0029 §4). */
function parseFollow(raw: Record<string, unknown>, type: IncomingFollow["type"]): ParsedZaloEvent {
  const { oa_id: accountId, follower } = raw;
  if (!isId(accountId) || !isObject(follower) || !isId(follower.id)) return { kind: "ignored", event: type };
  return { kind: "follow", accountId, follow: { senderId: follower.id, type, at: eventTime(raw.timestamp) } };
}

function parseContact(raw: Record<string, unknown>): ParsedZaloEvent {
  const { sender, recipient, info, message } = raw;
  const phone = isObject(info) && (typeof info.phone === "string" || typeof info.phone === "number") ? String(info.phone) : "";
  if (!isObject(sender) || !isObject(recipient) || !isId(sender.id) || !isId(recipient.id) || phone.trim() === "") {
    return { kind: "ignored", event: CONTACT_EVENT };
  }
  return {
    kind: "contact",
    accountId: recipient.id,
    contact: { externalId: messageId(message), senderId: sender.id, sentAt: eventTime(raw.timestamp), phone },
  };
}

export function parseZaloEvent(raw: unknown): ParsedZaloEvent {
  if (!isObject(raw)) return { kind: "invalid" };
  const event = raw.event_name;
  if (typeof event !== "string" || !EVENT_NAME.test(event)) return { kind: "invalid" };
  if (event === "follow" || event === "unfollow") return parseFollow(raw, event);
  if (event === CONTACT_EVENT) return parseContact(raw);
  const unsupported = UNSUPPORTED_EVENTS.has(event);
  if (event !== "user_send_text" && !unsupported) return { kind: "ignored", event };

  const { sender, recipient, message } = raw;
  if (!isObject(sender) || !isObject(recipient) || !isObject(message)) return { kind: "invalid" };
  const senderId = sender.id;
  const accountId = recipient.id;
  if (!isId(senderId) || !isId(accountId)) return { kind: "invalid" };

  const text = cleanText(message.text);
  return {
    kind: "message",
    accountId,
    message: {
      externalId: messageId(message),
      senderId,
      sentAt: eventTime(raw.timestamp),
      // A text event with no text left has nothing to store but the fact that something came.
      content: !unsupported && text !== null ? { type: "text", text } : { type: "unsupported", event, caption: text },
    },
  };
}
