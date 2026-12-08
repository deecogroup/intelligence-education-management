// Installs or upgrades the pg-boss schema and queues, then grants the app role what it needs
// (issue #80, ADR 0011 §7). Run by `pnpm db:migrate` (and the db test setup) with the OWNER
// connection, after the migrations: the app role has no DDL, so the web app and the worker start
// pg-boss with its migration off. Idempotent.
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { PGBOSS_SCHEMA, QUEUES } from "../../src/lib/messaging/queue/queues";

/** The app role (scripts/db/bootstrap.sql). */
const APP_ROLE = "iem_app";

/**
 * Grants of ADR 0011 §7: usage on the schema, DML on its tables, usage on its sequences, execute
 * on its functions, and the same as default privileges for objects a pg-boss upgrade adds. No
 * CREATE on the schema, no ownership. Exported for the db tests.
 */
export function pgBossGrants(schema = PGBOSS_SCHEMA, role = APP_ROLE): string[] {
  const s = `"${schema}"`;
  return [
    `GRANT USAGE ON SCHEMA ${s} TO ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${s} TO ${role}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${s} TO ${role}`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${s} TO ${role}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE iem_owner IN SCHEMA ${s} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE iem_owner IN SCHEMA ${s} GRANT USAGE, SELECT ON SEQUENCES TO ${role}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE iem_owner IN SCHEMA ${s} GRANT EXECUTE ON FUNCTIONS TO ${role}`,
  ];
}

export async function installPgBoss(ownerUrl: string): Promise<string> {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    schema: PGBOSS_SCHEMA,
    migrate: true,
    supervise: false,
    schedule: false,
    registerInstance: false,
    openTelemetry: { enabled: false },
    max: 2,
  });
  boss.on("error", (e: Error) => console.error(`pg-boss: ${e.message}`));
  await boss.start();
  try {
    for (const [name, options] of Object.entries(QUEUES)) {
      if (await boss.getQueue(name)) {
        // The policy of an existing queue cannot change; every other option is kept current.
        const { policy: _policy, ...rest } = options;
        void _policy;
        await boss.updateQueue(name, rest);
      } else {
        await boss.createQueue(name, options);
      }
    }
  } finally {
    await boss.stop({ graceful: true, timeout: 30_000 });
  }

  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      for (const statement of pgBossGrants()) await tx.unsafe(statement);
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
  return `pg-boss schema "${PGBOSS_SCHEMA}" ready (queues: ${Object.keys(QUEUES).join(", ")}); ${APP_ROLE} granted.`;
}
