// Built-in message templates (issue #82): the sync of src/lib/messaging/templates/catalog.ts
// into message_template_default (scripts/db/message-templates.mts), run by global-setup as by
// `pnpm db:migrate`. Changes are made in rolled-back transactions.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withTenant } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { TEXT_MESSAGE_TYPES } from "@/lib/messaging/templates/catalog";
import { desiredDefaults } from "@/lib/messaging/templates/sync-plan";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { syncMessageTemplateDefaults } from "../../scripts/db/message-templates.mts";

const [A] = SEED_TENANTS;
const system: RequestContext = {
  actorType: "system",
  tenantId: A.id,
  userId: null,
  role: null,
  branchIds: A.branches.map((b) => b.id),
};

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

type Row = { id: string; message_type: string; channel: string; revision: number; body: string; parameters: string[]; active: boolean };
const rows = async (db: Db | Tx, where = sql`true`) =>
  (await db.execute(
    sql`select id, message_type, channel, revision, body, parameters, active from message_template_default
        where ${where} order by message_type, channel, revision`,
  )) as unknown as Row[];

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await expect(
    owner.db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

describe("message template sync", () => {
  it("stores one active built-in text per message type and channel, equal to the catalog", async () => {
    const active = await rows(owner.db, sql`active`);
    expect(active).toHaveLength(TEXT_MESSAGE_TYPES.length * 2);
    for (const d of desiredDefaults()) {
      const r = active.find((x) => x.message_type === d.messageType && x.channel === d.channel);
      expect(r, `${d.messageType}/${d.channel}`).toBeDefined();
      expect(r!.body).toBe(d.body);
      expect(r!.parameters).toEqual(d.parameters);
    }
  });

  it("changes nothing when run again (idempotent)", async () => {
    await rolledBack(async (tx) => {
      expect(await syncMessageTemplateDefaults(tx)).toEqual({ inserted: 0, activated: 0, deactivated: 0 });
    });
  });

  it("adds a new revision for a changed text, keeps the old one unchanged, and goes back by re-activating", async () => {
    await rolledBack(async (tx) => {
      const before = await rows(tx, sql`message_type = 'absent_notice' and channel = 'sms'`);
      const old = before.find((r) => r.active)!;
      const changed = desiredDefaults().map((d) =>
        d.messageType === "absent_notice" && d.channel === "sms"
          ? { ...d, body: `${d.body} Xin cảm ơn.`, parameters: [...d.parameters] }
          : d,
      );
      expect(await syncMessageTemplateDefaults(tx, changed)).toEqual({ inserted: 1, activated: 0, deactivated: 1 });
      const after = await rows(tx, sql`message_type = 'absent_notice' and channel = 'sms'`);
      expect(after).toHaveLength(before.length + 1);
      const kept = after.find((r) => r.id === old.id)!;
      expect({ ...kept, active: true }).toEqual(old);
      expect(kept.active).toBe(false);
      const added = after.find((r) => r.active)!;
      expect(added.revision).toBe(Math.max(...before.map((r) => r.revision)) + 1);
      expect(added.body.endsWith("Xin cảm ơn.")).toBe(true);
      // Back to the catalog text: the stored revision is switched on again, nothing is copied.
      expect(await syncMessageTemplateDefaults(tx)).toEqual({ inserted: 0, activated: 1, deactivated: 1 });
      const back = await rows(tx, sql`message_type = 'absent_notice' and channel = 'sms' and active`);
      expect(back.map((r) => r.id)).toEqual([old.id]);
    });
  });

  it("refuses to run inside a tenant context", async () => {
    await expect(withTenant(system, (tx) => syncMessageTemplateDefaults(tx), owner.db)).rejects.toThrow(
      /without a tenant context/,
    );
  });

  it("the app reads the built-in texts in a tenant context", async () => {
    const seen = await withTenant(system, (tx) => rows(tx, sql`active`), app.db);
    expect(seen).toHaveLength(TEXT_MESSAGE_TYPES.length * 2);
  });
});
