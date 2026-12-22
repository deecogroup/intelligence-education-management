// Access token of a center's Official Account (issue #81, ADR 0020 §4). An access token is
// refreshed when it has under 5 minutes left, or when Zalo refuses it. The refresh token is single
// use, so one worker refreshes at a time: a lease on the row is claimed and released in two short
// transactions around the network call (no transaction is open during the call). Never logs or
// returns a token except the access token to the channel that uses it.
import { randomUUID } from "node:crypto";
import { CredentialDecryptError, credentialAad, type CredentialCipher } from "../credentials/cipher";
import { CREDENTIAL_CHANNEL, type CredentialRow, type CredentialStore } from "../credentials/store";
import type { ZaloClient } from "./client";

export const REFRESH_MARGIN_MS = 5 * 60_000;
export const LEASE_WAIT_MS = 5_000;
const LEASE_POLL_MS = 500;

export type TokenFailure = "send_failed" | "channel_auth_failed" | "channel_not_configured";
export type TokenResult =
  | { ok: true; accessToken: string; /** To tell a refresh which token Zalo refused. */ accessTokenEncrypted: string }
  | { ok: false; error: TokenFailure };

export type TokenManagerDeps = {
  store: CredentialStore;
  cipher: CredentialCipher;
  client: ZaloClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  newLeaseId?: () => string;
  /** Lines with a center id and Zalo's error number only, never a token. */
  log?: (line: string) => void;
};

/** Pauses before the 2nd and 3rd try to store a refreshed pair (well inside the 60 s lease). */
export const STORE_RETRY_DELAYS_MS = [250, 1_000];

export function createTokenManager(deps: TokenManagerDeps) {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const leaseId = deps.newLeaseId ?? randomUUID;

  const fresh = (row: CredentialRow, refused: string | null): boolean =>
    row.accessTokenEncrypted !== null &&
    row.accessTokenEncrypted !== refused &&
    row.accessTokenExpiresAt !== null &&
    row.accessTokenExpiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS;

  function decryptStored(tenantId: string, row: CredentialRow): TokenResult {
    try {
      const accessToken = deps.cipher.decrypt(row.accessTokenEncrypted!, credentialAad(tenantId, CREDENTIAL_CHANNEL, "access"));
      return { ok: true, accessToken, accessTokenEncrypted: row.accessTokenEncrypted! };
    } catch (e) {
      // A value that does not decrypt is a platform fault (key lost or changed): the row stays active.
      if (e instanceof CredentialDecryptError) return { ok: false, error: "channel_auth_failed" };
      throw e;
    }
  }

  /** Another worker holds the lease: look again for up to 5 seconds. */
  async function waitForOther(tenantId: string, refused: string | null): Promise<TokenResult> {
    for (let waited = 0; waited < LEASE_WAIT_MS; waited += LEASE_POLL_MS) {
      await sleep(LEASE_POLL_MS);
      const row = await deps.store.read(tenantId);
      if (!row) return { ok: false, error: "channel_not_configured" };
      if (row.status !== "active") return { ok: false, error: "channel_auth_failed" };
      if (fresh(row, refused)) return decryptStored(tenantId, row);
    }
    return { ok: false, error: "send_failed" };
  }

  async function refresh(tenantId: string, refused: string | null, onlyIfNeeded: boolean): Promise<TokenResult> {
    const id = leaseId();
    const claimed = await deps.store.claimLease(tenantId, id, now());
    if (!claimed) {
      const row = await deps.store.read(tenantId);
      if (!row) return { ok: false, error: "channel_not_configured" };
      if (row.status !== "active") return { ok: false, error: "channel_auth_failed" };
      return waitForOther(tenantId, refused);
    }
    // Someone refreshed between our read and our claim: use that token, keep the refresh token as it is.
    if (onlyIfNeeded && fresh(claimed, refused)) {
      await deps.store.releaseLease(tenantId, id);
      return decryptStored(tenantId, claimed);
    }
    let refreshToken: string;
    try {
      refreshToken = deps.cipher.decrypt(claimed.refreshTokenEncrypted, credentialAad(tenantId, CREDENTIAL_CHANNEL, "refresh"));
    } catch (e) {
      await deps.store.releaseLease(tenantId, id);
      if (e instanceof CredentialDecryptError) return { ok: false, error: "channel_auth_failed" };
      throw e;
    }
    const result = await deps.client.refreshAccessToken(refreshToken);
    switch (result.kind) {
      case "unavailable":
        await deps.store.releaseLease(tenantId, id);
        return { ok: false, error: "send_failed" };
      case "refused":
        deps.log?.(`zalo: token refresh for center ${tenantId} refused with error number ${result.code ?? "unknown"}`);
        await deps.store.releaseLease(tenantId, id);
        return { ok: false, error: "channel_auth_failed" };
      case "refresh_token_refused":
        deps.log?.(`zalo: refresh token of center ${tenantId} refused with error number ${result.code ?? "unknown"}`);
        await deps.store.markAuthFailed(tenantId, id);
        return { ok: false, error: "channel_auth_failed" };
      case "ok": {
        const at = now();
        const accessTokenEncrypted = deps.cipher.encrypt(result.accessToken, credentialAad(tenantId, CREDENTIAL_CHANNEL, "access"));
        const values = {
          refreshTokenEncrypted: deps.cipher.encrypt(result.refreshToken, credentialAad(tenantId, CREDENTIAL_CHANNEL, "refresh")),
          accessTokenEncrypted,
          accessTokenExpiresAt: new Date(at.getTime() + result.expiresInSeconds * 1000),
          now: at,
        };
        // Zalo has already ended the old refresh token: the new pair exists only here, so a
        // failed write is tried again (ADR 0020 §4) before it is given up.
        for (let attempt = 0; attempt <= STORE_RETRY_DELAYS_MS.length; attempt++) {
          if (attempt > 0) await sleep(STORE_RETRY_DELAYS_MS[attempt - 1]);
          try {
            if (await deps.store.storeRefreshed(tenantId, id, values)) return { ok: true, accessToken: result.accessToken, accessTokenEncrypted };
            // Matched no row. If an earlier try's answer was lost, that try may have committed:
            // our own value on the row says so. Otherwise the lease ran out and another worker took over.
            const row = await deps.store.read(tenantId);
            if (row?.accessTokenEncrypted === accessTokenEncrypted) return { ok: true, accessToken: result.accessToken, accessTokenEncrypted };
            return { ok: false, error: "send_failed" };
          } catch {
            // Connection reset, failover, pool timeout: try again.
          }
        }
        deps.log?.(`zalo: could not store the refreshed login of center ${tenantId} after ${STORE_RETRY_DELAYS_MS.length + 1} tries`);
        return { ok: false, error: "send_failed" };
      }
    }
  }

  return {
    /**
     * A usable access token. `refused` is the stored value Zalo just refused: a refresh is then
     * forced, and a token that differs from it (another worker's) is used as it is.
     */
    async getAccessToken(tenantId: string, refused: string | null = null): Promise<TokenResult> {
      const row = await deps.store.read(tenantId);
      if (!row) return { ok: false, error: "channel_not_configured" };
      if (row.status !== "active") return { ok: false, error: "channel_auth_failed" };
      if (fresh(row, refused)) return decryptStored(tenantId, row);
      return refresh(tenantId, refused, true);
    },

    /**
     * The minute sweep's keep-alive: refreshes an `active` login whose refresh token is over 30 days
     * old. Returns null when nothing was due.
     */
    async refreshIfStale(tenantId: string): Promise<TokenResult | null> {
      if (!(await deps.store.isStale(tenantId, now()))) return null;
      return refresh(tenantId, null, false);
    },
  };
}

export type TokenManager = ReturnType<typeof createTokenManager>;
