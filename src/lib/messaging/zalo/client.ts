// Zalo HTTP client (issue #81, ADR 0020 §6; every address and field is UNVERIFIED, see the ADR).
// `fetch` is injected, every call has a 10 second timeout, and nothing here throws or returns
// Zalo's text: only codes. Tokens and the app secret are never logged or put in an error.
import { REFRESH_TOKEN_REFUSED_CODES, REFRESH_TOKEN_REFUSED_NAMES } from "./errors";

export const ZALO_TIMEOUT_MS = 10_000;
export const ZALO_TOKEN_URL = "https://oauth.zaloapp.com/v4/oa/access_token";
export const ZALO_TEMPLATE_URL = "https://business.openapi.zalo.me/message/template";
export const ZALO_FOLLOWER_URL = "https://openapi.zalo.me/v3.0/oa/message/cs";

/** A button title is at most this long (UNVERIFIED, ADR 0030 §6). */
export const ZALO_BUTTON_TITLE_MAX = 100;

/** A button of an OA message: `quick_reply` sends `payload` back as the follower's text (UNVERIFIED shapes). */
export type ZaloButton = { kind: "quick_reply"; title: string; payload: string } | { kind: "link"; title: string; url: string };

function buttonTemplate(buttons: readonly ZaloButton[]) {
  return {
    type: "template",
    payload: {
      buttons: buttons.map((b) => ({
        title: Array.from(b.title).slice(0, ZALO_BUTTON_TITLE_MAX).join(""),
        ...(b.kind === "quick_reply" ? { type: "oa.query.hide", payload: b.payload } : { type: "oa.open.url", payload: { url: b.url } }),
      })),
    },
  };
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type RefreshResult =
  | { kind: "ok"; accessToken: string; refreshToken: string; expiresInSeconds: number }
  /** The refresh token itself is refused: the center must connect again. */
  | { kind: "refresh_token_refused"; /** Zalo's error number, for the log. */ code: number | null }
  /** Another refusal (app id or secret): a platform fault, the login stays active. */
  | { kind: "refused"; code: number | null }
  /** Timeout, 429, 5xx, connection problem or an unreadable answer. */
  | { kind: "unavailable" };

export type SendResult =
  | { kind: "ok"; messageId: string }
  /** Zalo's own `error` code (HTTP 200, non-zero). */
  | { kind: "error"; code: number }
  /** Rate limit, 5xx or a connection that never opened: nothing reached Zalo, retry. */
  | { kind: "unavailable" }
  /** The request went out and no usable answer came (timeout, reset, unreadable): it may have been delivered. */
  | { kind: "unknown" };

export type ZaloClientConfig = { appId: string; appSecret: string; fetch?: FetchLike; timeoutMs?: number };

type Called = { kind: "response"; status: number; body: unknown } | { kind: "not_sent" } | { kind: "lost" };

const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ERR_INVALID_URL"]);

function causeCode(e: unknown): string | undefined {
  const c = (e as { cause?: { code?: unknown }; code?: unknown } | null) ?? {};
  const code = c.cause?.code ?? c.code;
  return typeof code === "string" ? code : undefined;
}

export function createZaloClient(config: ZaloClientConfig) {
  const doFetch: FetchLike = config.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = config.timeoutMs ?? ZALO_TIMEOUT_MS;

  async function call(url: string, init: RequestInit): Promise<Called> {
    let res: Response;
    try {
      res = await doFetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const code = causeCode(e);
      return code && NOT_SENT_CODES.has(code) ? { kind: "not_sent" } : { kind: "lost" };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { kind: "response", status: res.status, body };
  }

  const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : null);

  async function send(url: string, accessToken: string, payload: unknown): Promise<SendResult> {
    const r = await call(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", access_token: accessToken },
      body: JSON.stringify(payload),
    });
    if (r.kind === "not_sent") return { kind: "unavailable" };
    if (r.kind === "lost") return { kind: "unknown" };
    if (r.status === 429 || r.status >= 500) return { kind: "unavailable" };
    const body = record(r.body);
    const code = body ? num(body.error) : null;
    if (code === null) return { kind: "unknown" };
    if (code !== 0) return { kind: "error", code };
    const data = record(body?.data);
    const id = data && typeof data.msg_id === "string" && data.msg_id !== "" ? data.msg_id : data && typeof data.message_id === "string" ? data.message_id : null;
    // Accepted without an id: it was delivered, so keep a record rather than fail.
    return { kind: "ok", messageId: id ?? "zalo-no-id" };
  }

  return {
    async refreshAccessToken(refreshToken: string): Promise<RefreshResult> {
      const r = await call(ZALO_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", secret_key: config.appSecret },
        body: new URLSearchParams({ refresh_token: refreshToken, app_id: config.appId, grant_type: "refresh_token" }).toString(),
      });
      if (r.kind !== "response") return { kind: "unavailable" };
      if (r.status === 429 || r.status >= 500) return { kind: "unavailable" };
      const body = record(r.body);
      if (!body) return { kind: "unavailable" };
      if (body.error !== undefined && body.error !== 0 && body.error !== "0") {
        const code = num(body.error);
        const name = typeof body.error_name === "string" ? body.error_name : typeof body.error === "string" ? body.error : "";
        if ((code !== null && REFRESH_TOKEN_REFUSED_CODES.has(code)) || REFRESH_TOKEN_REFUSED_NAMES.has(name)) {
          return { kind: "refresh_token_refused", code };
        }
        return { kind: "refused", code };
      }
      const expires = num(body.expires_in);
      if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string" || !body.access_token || !body.refresh_token || expires === null || expires <= 0) {
        return { kind: "unavailable" };
      }
      return { kind: "ok", accessToken: body.access_token, refreshToken: body.refresh_token, expiresInSeconds: expires };
    },

    /** A ZNS template message by phone (`84…`, no plus). `development` reaches only the app's administrators. */
    sendTemplate(v: {
      accessToken: string;
      phone: string;
      templateId: string;
      templateData: Record<string, string>;
      trackingId: string;
      development: boolean;
    }): Promise<SendResult> {
      return send(ZALO_TEMPLATE_URL, v.accessToken, {
        phone: v.phone,
        template_id: v.templateId,
        template_data: v.templateData,
        tracking_id: v.trackingId,
        ...(v.development ? { mode: "development" } : {}),
      });
    },

    /** An OA message to a follower by Zalo user id. Has no development mode. */
    sendFollowerText(v: { accessToken: string; userId: string; text: string; buttons?: readonly ZaloButton[] }): Promise<SendResult> {
      return send(ZALO_FOLLOWER_URL, v.accessToken, {
        recipient: { user_id: v.userId },
        message: { text: v.text, ...(v.buttons?.length ? { attachment: buttonTemplate(v.buttons) } : {}) },
      });
    },
  };
}

export type ZaloClient = ReturnType<typeof createZaloClient>;
