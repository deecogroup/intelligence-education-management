// Incoming Zalo events (issue #135, ADR 0028): one address for every center, on the root domain only (proxy.ts).
// No session and no Origin check: the signature protects it. Without ZALO_WEBHOOK_SECRET the address does not exist.
// With FEATURE_ZALO_LINKING on it also reads link codes, follow events and shared phone numbers (ADR 0029).
// Logs hold the event name and outcome only: never the text, the sender or the Official Account id. A database
// error is reported without its message or stack, which can carry the query's values.
import { createHash } from "node:crypto";
import { resolveTenantByChannelAccount, TenantNotActiveError } from "@/db";
import { env } from "@/lib/env";
import { applyFollowEvent, storeInboundMessage, storeSharedPhone } from "@/lib/messaging/inbound/store";
import { CONTACT_EVENT, parseZaloEvent } from "@/lib/messaging/inbound/zalo-event";
import { verifyZaloSignature, ZALO_SIGNATURE_HEADER } from "@/lib/messaging/inbound/zalo-signature";
import { reportError } from "@/lib/observability/error-reporter";
import { metrics } from "@/lib/observability/metrics";

const MAX_BODY_BYTES = 64 * 1024;
const ROUTE = "/api/webhooks/zalo";

/**
 * What the error reporter may see: the class, and through `cause` only the database code and names it allow-lists.
 * The original stack is left out: it repeats the message, and a line of a parent's text can look like a frame.
 */
function withoutValues(error: unknown): Error {
  const safe = new Error("zalo webhook failed", { cause: error });
  if (error instanceof Error) safe.name = error.constructor.name;
  return safe;
}

const answer = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/** The raw bytes, or null when there are more than the limit (the rest is not read). */
async function readBody(request: Request): Promise<Buffer | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  if (!request.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks);
}

/** `timestamp` and `app_id`, the only things read before the signature is checked. */
function signedParts(raw: unknown): { appId: unknown; timestamp: string | null } {
  if (typeof raw !== "object" || raw === null) return { appId: null, timestamp: null };
  const { app_id: appId, timestamp } = raw as Record<string, unknown>;
  return { appId, timestamp: typeof timestamp === "string" || typeof timestamp === "number" ? String(timestamp) : null };
}

export async function POST(request: Request): Promise<Response> {
  const config = env();
  const { ZALO_WEBHOOK_SECRET: secret, ZALO_APP_ID: appId } = config;
  if (!secret || !appId) return answer(404);

  const rawBody = await readBody(request);
  if (!rawBody) return answer(413);
  let raw: unknown;
  try {
    raw = JSON.parse(rawBody.toString("utf8"));
  } catch {
    raw = undefined;
  }
  const signed = signedParts(raw);
  const header = request.headers.get(ZALO_SIGNATURE_HEADER);
  if (signed.appId !== appId || signed.timestamp === null || !verifyZaloSignature({ appId, secret, rawBody, timestamp: signed.timestamp, header })) {
    console.warn("zalo webhook: outcome=refused");
    return answer(401);
  }

  const parsed = parseZaloEvent(raw);
  if (parsed.kind === "invalid") {
    console.warn("zalo webhook: outcome=invalid");
    return answer(400);
  }
  if (parsed.kind === "ignored") {
    console.info(`zalo webhook: event=${parsed.event} outcome=ignored`);
    return answer(200);
  }

  const linking = config.FEATURE_ZALO_LINKING === "on";
  let event: string;
  if (parsed.kind === "message") event = parsed.message.content.type === "text" ? "user_send_text" : parsed.message.content.event;
  else event = parsed.kind === "follow" ? parsed.follow.type : CONTACT_EVENT;
  const log = (outcome: string) => console.info(`zalo webhook: event=${event} outcome=${outcome}`);
  // Off, only messages are handled (ADR 0028).
  if (parsed.kind !== "message" && !linking) {
    log("ignored");
    return answer(200);
  }
  /** Zalo's message id, or for an event without one the hash of its body (ADR 0028 §4). */
  const externalId = (id: string | null) => id ?? `sha256:${createHash("sha256").update(rawBody).digest("hex")}`;
  let tenantId: string | null = null;
  try {
    tenantId = await resolveTenantByChannelAccount("zalo", parsed.accountId);
    if (!tenantId) {
      log("no_center");
      return answer(200);
    }
    let result: { outcome: string };
    if (parsed.kind === "follow") {
      result = await applyFollowEvent(tenantId, parsed.follow);
    } else if (parsed.kind === "contact") {
      const contact = { ...parsed.contact, externalId: externalId(parsed.contact.externalId) };
      result = await storeSharedPhone(tenantId, contact, { proven: config.ZALO_SHARED_PHONE_PROVEN === "on" });
    } else {
      const message = { ...parsed.message, externalId: externalId(parsed.message.externalId) };
      result = await storeInboundMessage(tenantId, message, undefined, { linking });
    }
    log(result.outcome);
    return answer(200);
  } catch (error) {
    // Suspended between the lookup and the transaction: the same as an unknown account.
    if (error instanceof TenantNotActiveError) {
      log("no_center");
      return answer(200);
    }
    log("error");
    metrics().countError(ROUTE, "route");
    // Not awaited: a slow error sink must not delay the answer to Zalo.
    void reportError(withoutValues(error), { source: "web", route: ROUTE, routeType: "route", method: "POST", tenantId: tenantId ?? undefined }, config);
    return answer(500);
  }
}
