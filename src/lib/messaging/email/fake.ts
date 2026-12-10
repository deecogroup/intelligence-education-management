import { randomUUID } from "node:crypto";
import { addToEmailOutbox } from "./outbox";
import type { EmailChannel } from "./types";

/**
 * Stands in for a real provider until one is chosen. Never does network I/O. When `keepInOutbox`
 * (development and test) the email is kept in the in-memory outbox for /dev/outbox; on staging
 * it is discarded, so nothing is held where nobody may read it and nothing reaches a person.
 */
export function createFakeEmailChannel(keepInOutbox: boolean): EmailChannel {
  return {
    name: "fake",
    async send(message) {
      const id = keepInOutbox
        ? addToEmailOutbox({ tenantId: message.tenantId, to: message.to, subject: message.subject, text: message.text })
        : randomUUID();
      return { ok: true, providerMessageId: `fake-email-${id}`, costVnd: 0 };
    },
  };
}
