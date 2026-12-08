// Template sync (issue #82, ADR 0011): makes message_template_default match the catalog in
// src/lib/messaging/templates/catalog.ts. Runs with the OWNER connection and NO tenant context
// (the only context the table's write policy admits), from migrate.mts after the migrations and
// standalone with `pnpm db:sync-templates`. Idempotent: a second run changes nothing.
// A changed text is a new revision; stored revisions only switch `active` (message_template_guard).
import { sql } from "drizzle-orm";
import type { Db, Tx } from "../../src/db/client";
import { messageTemplateDefault } from "../../src/db/schema";
import { desiredDefaults, planTemplateSync, type DesiredDefault, type StoredDefault } from "../../src/lib/messaging/templates/sync-plan";

export type TemplateSyncResult = { inserted: number; activated: number; deactivated: number };

export async function syncMessageTemplateDefaults(
  db: Db | Tx,
  desired: readonly DesiredDefault[] = desiredDefaults(),
): Promise<TemplateSyncResult> {
  return db.transaction(async (tx) => {
    const [{ tenant }] = (await tx.execute(sql`select app_current_tenant_id() as tenant`)) as unknown as {
      tenant: string | null;
    }[];
    if (tenant !== null) throw new Error("The template sync must run without a tenant context");
    // One sync at a time (two deploys at once would both insert the same revision). Give up after
    // 10 s instead of queueing behind a long transaction; the deploy fails and is re-run.
    await tx.execute(sql`set local lock_timeout = '10s'`);
    await tx.execute(sql`lock table message_template_default in share row exclusive mode`);
    const stored: StoredDefault[] = (await tx.select().from(messageTemplateDefault)).map((r) => ({
      id: r.id,
      messageType: r.messageType,
      channel: r.channel,
      revision: r.revision,
      body: r.body,
      parameters: r.parameters,
      zaloTemplateId: r.zaloTemplateId,
      active: r.active,
    }));
    const result: TemplateSyncResult = { inserted: 0, activated: 0, deactivated: 0 };
    for (const a of planTemplateSync(desired, stored)) {
      if (a.kind === "deactivate" || a.kind === "activate") {
        await tx
          .update(messageTemplateDefault)
          .set({ active: a.kind === "activate" })
          .where(sql`${messageTemplateDefault.id} = ${a.id}`);
        result[a.kind === "activate" ? "activated" : "deactivated"]++;
      } else {
        await tx.insert(messageTemplateDefault).values({
          messageType: a.messageType,
          channel: a.channel,
          revision: a.revision,
          body: a.body,
          parameters: a.parameters,
          active: true,
        });
        result.inserted++;
      }
    }
    return result;
  });
}

export function describeSync(r: TemplateSyncResult): string {
  return r.inserted + r.activated + r.deactivated === 0
    ? "Message templates up to date."
    : `Message templates synced: ${r.inserted} new revisions, ${r.activated} re-activated, ${r.deactivated} switched off.`;
}
