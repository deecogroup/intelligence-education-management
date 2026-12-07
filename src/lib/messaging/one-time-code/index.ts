// Portal one-time codes: channel adapter, fake outbox and send log (issue #42, ADR 0009).
export { getOneTimeCodeChannel, getOneTimeCodeRoute } from "./channels";
export { refuseUnsafeRecipient } from "./guard";
export { readOutbox, type OutboxEntry } from "./outbox";
export { sendOneTimeCode, type SendOneTimeCodeInput } from "./send";
export { ONE_TIME_CODE_PATTERN, renderOneTimeCodeText } from "./template";
export type * from "./types";
