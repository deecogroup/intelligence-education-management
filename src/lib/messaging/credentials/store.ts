// Reads and writes `message_channel_credential` (issue #81, migration 0162, ADR 0020 §2, §4). Only
// the system actor of the center can see a row (RLS), so every call is a short withSystemActor
// transaction; none is open during a network call. Values here are ciphertext: this module never
// decrypts, logs or audits them. A change of the Official Account id ends the center's links (ADR 0029 §5): it
// needs a confirmation and each ended link is audited.
import { sql } from "drizzle-orm";
import { withSystemActor, type Tx } from "@/db";
import { writeAudit, writeAuditMany } from "@/lib/audit/write";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;
export type CredentialStoreDb = Db;

export const CREDENTIAL_CHANNEL = "zalo";
/** How long one worker may hold the refresh lease (ADR 0020 §4). */
export const REFRESH_LEASE_SECONDS = 60;
/** An active login whose refresh token is older than this is refreshed by the sweep (ADR 0020 §4). */
export const STALE_REFRESH_DAYS = 30;
/** Audit rows per insert when an account change ends the links of many parents. */
const AUDIT_CHUNK = 500;

export type CredentialRow = {
  accountId: string;
  status: "active" | "auth_failed";
  refreshTokenEncrypted: string;
  accessTokenEncrypted: string | null;
  accessTokenExpiresAt: Date | null;
  refreshedAt: Date;
};

type Raw = {
  account_id: string;
  status: "active" | "auth_failed";
  refresh_token_encrypted: string;
  access_token_encrypted: string | null;
  access_token_expires_at: Date | string | null;
  refreshed_at: Date | string;
};

const COLUMNS = sql`account_id, status, refresh_token_encrypted, access_token_encrypted, access_token_expires_at, refreshed_at`;
const iso = (d: Date) => sql`${d.toISOString()}::timestamptz`;

function toRow(r: Raw): CredentialRow {
  return {
    accountId: r.account_id,
    status: r.status,
    refreshTokenEncrypted: r.refresh_token_encrypted,
    accessTokenEncrypted: r.access_token_encrypted,
    accessTokenExpiresAt: r.access_token_expires_at === null ? null : new Date(r.access_token_expires_at),
    refreshedAt: new Date(r.refreshed_at),
  };
}

async function rows(tx: Tx, q: ReturnType<typeof sql>): Promise<Raw[]> {
  return (await tx.execute(q)) as unknown as Raw[];
}

/** The center is connected to another Official Account: changing it ends its links and needs `changeAccount`. */
export class AccountChangeNotConfirmedError extends Error {
  constructor(
    readonly previousAccountId: string,
    readonly links: number,
  ) {
    super("the center is connected to another Official Account");
    this.name = "AccountChangeNotConfirmedError";
  }
}

export type CredentialStore = ReturnType<typeof createCredentialStore>;

export function createCredentialStore(deps: { db?: Db } = {}) {
  const run = <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) => withSystemActor(tenantId, fn, deps.db);
  return {
    async read(tenantId: string): Promise<CredentialRow | null> {
      return run(tenantId, async (tx) => {
        const [r] = await rows(tx, sql`select ${COLUMNS} from message_channel_credential where channel = ${CREDENTIAL_CHANNEL}`);
        return r ? toRow(r) : null;
      });
    },

    /**
     * Step 1 of a refresh: takes the lease where the login is `active` and no lease is running, and
     * returns the row as it is now (another worker may have refreshed since the caller read it).
     * Null when the lease is not free or the login is not active.
     */
    async claimLease(tenantId: string, leaseId: string, now: Date): Promise<CredentialRow | null> {
      return run(tenantId, async (tx) => {
        const until = new Date(now.getTime() + REFRESH_LEASE_SECONDS * 1000);
        const [r] = await rows(
          tx,
          sql`update message_channel_credential
                 set refresh_lease_id = ${leaseId}::uuid, refresh_lease_until = ${iso(until)}
               where channel = ${CREDENTIAL_CHANNEL} and status = 'active'
                 and (refresh_lease_until is null or refresh_lease_until <= ${iso(now)})
               returning ${COLUMNS}`,
        );
        return r ? toRow(r) : null;
      });
    },

    /** Step 3: stores both new tokens where the lease is still ours, and clears it. */
    async storeRefreshed(
      tenantId: string,
      leaseId: string,
      v: { refreshTokenEncrypted: string; accessTokenEncrypted: string; accessTokenExpiresAt: Date; now: Date },
    ): Promise<boolean> {
      return run(tenantId, async (tx) => {
        const done = await rows(
          tx,
          sql`update message_channel_credential
                 set refresh_token_encrypted = ${v.refreshTokenEncrypted},
                     access_token_encrypted = ${v.accessTokenEncrypted},
                     access_token_expires_at = ${iso(v.accessTokenExpiresAt)},
                     refreshed_at = ${iso(v.now)}, refresh_lease_id = null, refresh_lease_until = null
               where channel = ${CREDENTIAL_CHANNEL} and refresh_lease_id = ${leaseId}::uuid
               returning account_id`,
        );
        return done.length === 1;
      });
    },

    /** Clears the lease without a change (timeout, 5xx, unreadable answer, platform fault). */
    async releaseLease(tenantId: string, leaseId: string): Promise<void> {
      await run(tenantId, async (tx) => {
        await tx.execute(
          sql`update message_channel_credential set refresh_lease_id = null, refresh_lease_until = null
               where channel = ${CREDENTIAL_CHANNEL} and refresh_lease_id = ${leaseId}::uuid`,
        );
      });
    },

    /** Zalo refused the refresh token itself: only connecting again makes the login `active`. */
    async markAuthFailed(tenantId: string, leaseId: string): Promise<void> {
      await run(tenantId, async (tx) => {
        await tx.execute(
          sql`update message_channel_credential
                 set status = 'auth_failed', refresh_lease_id = null, refresh_lease_until = null
               where channel = ${CREDENTIAL_CHANNEL} and refresh_lease_id = ${leaseId}::uuid`,
        );
      });
    },

    /** True when the login is `active` and its refresh token was last replaced over STALE_REFRESH_DAYS ago. */
    async isStale(tenantId: string, now: Date): Promise<boolean> {
      return run(tenantId, async (tx) => {
        const cutoff = new Date(now.getTime() - STALE_REFRESH_DAYS * 86_400_000);
        const found = await rows(
          tx,
          sql`select account_id from message_channel_credential
               where channel = ${CREDENTIAL_CHANNEL} and status = 'active' and refreshed_at < ${iso(cutoff)}`,
        );
        return found.length > 0;
      });
    },

    /**
     * Connects (or reconnects) a center: stores the encrypted tokens and makes the login `active`. Another
     * Official Account id than the stored one throws AccountChangeNotConfirmedError unless `changeAccount`;
     * the database then ends every link and code of the center. Answers the number of links ended.
     */
    async connect(
      tenantId: string,
      v: { accountId: string; refreshTokenEncrypted: string; accessTokenEncrypted: string | null; accessTokenExpiresAt: Date | null; now: Date },
      { changeAccount = false }: { changeAccount?: boolean } = {},
    ): Promise<{ linksEnded: number }> {
      return run(tenantId, async (tx) => {
        const [current] = await rows(tx, sql`select account_id from message_channel_credential where channel = ${CREDENTIAL_CHANNEL} for update`);
        const changed = current !== undefined && current.account_id !== v.accountId;
        let ended: { guardian_id: string }[] = [];
        if (changed) {
          if (!changeAccount) {
            const found = (await tx.execute(
              sql`select 1 from guardian_channel_link where channel = ${CREDENTIAL_CHANNEL}`,
            )) as unknown as unknown[];
            throw new AccountChangeNotConfirmedError(current.account_id, found.length);
          }
          // Deleted here, before the account changes, so that what is counted and audited is what ended: the
          // trigger on the account id then finds nothing left (it ends the codes).
          ended = (await tx.execute(
            sql`delete from guardian_channel_link where channel = ${CREDENTIAL_CHANNEL} returning guardian_id`,
          )) as unknown as { guardian_id: string }[];
        }
        await tx.execute(
          sql`insert into message_channel_credential
                (tenant_id, channel, account_id, status, refresh_token_encrypted, access_token_encrypted,
                 access_token_expires_at, refreshed_at)
              values (${tenantId}::uuid, ${CREDENTIAL_CHANNEL}, ${v.accountId}, 'active', ${v.refreshTokenEncrypted},
                      ${v.accessTokenEncrypted}, ${v.accessTokenExpiresAt ? iso(v.accessTokenExpiresAt) : null}, ${iso(v.now)})
              on conflict (tenant_id, channel) do update
                set account_id = excluded.account_id, status = 'active',
                    refresh_token_encrypted = excluded.refresh_token_encrypted,
                    access_token_encrypted = excluded.access_token_encrypted,
                    access_token_expires_at = excluded.access_token_expires_at,
                    refreshed_at = excluded.refreshed_at, refresh_lease_id = null, refresh_lease_until = null`,
        );
        if (changed) {
          const parents = [...new Set(ended.map((l) => l.guardian_id))];
          await writeAudit(tx, {
            action: "message_channel.account_changed",
            entityType: "tenant",
            entityId: tenantId,
            // No "link" or "parent" in a metadata key (isForbiddenMetadataKey).
            metadata: { channel: CREDENTIAL_CHANNEL, previousAccountId: current.account_id, accountId: v.accountId, endedCount: parents.length },
            actor: { type: "system" },
          });
          for (let i = 0; i < parents.length; i += AUDIT_CHUNK) {
            await writeAuditMany(
              tx,
              parents.slice(i, i + AUDIT_CHUNK).map((guardianId) => ({
                action: "guardian.channel_unlinked" as const,
                entityType: "guardian" as const,
                entityId: guardianId,
                metadata: { channel: CREDENTIAL_CHANNEL, reason: "account_changed" },
                actor: { type: "system" as const },
              })),
            );
          }
        }
        return { linksEnded: ended.length };
      });
    },
  };
}
