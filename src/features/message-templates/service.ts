// Settings → Messages (issue #130 AC1-AC3, AC5). Contract: architecture.md "Migrated: message
// templates, sending modes and the approval queue", ADR 0011 §3i. Rules:
// - Owner only (`message_templates`); everyone else is refused (403, audited by the entry point)
//   before any query. The database repeats it (message_template and message_setting policies, 0030).
// - A save is a new revision of the override, never an edit; the previous one is switched off in the
//   same transaction. Going back to the built-in text switches the override off.
// - The text is checked here (unknown parameter, stray brace, length at maximum parameter length,
//   no link in an SMS); the database only checks its shape.
// - Mode and on/off are stamped on each message when it is filed (0143), so a change applies to
//   messages filed afterwards. The "Nhắc học phí" switch of Center rules writes the same rows
//   (`enabled` of the two tuition types, never the mode) under the same lock.
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { withTenant, type Tx } from "@/db";
import { AUTOMATIC_ONLY_MESSAGE_TYPES, MESSAGE_SENDING_MODES, MESSAGE_TEMPLATE_CHANNELS, MESSAGE_TYPES, type MessageSendingMode, type MessageTemplateChannel, type MessageType } from "@/db/schema";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { MESSAGE_TEMPLATE_SOURCES, hasSmsText, isSeededType } from "@/lib/messaging/templates/catalog";
import { placeholders } from "@/lib/messaging/templates/render";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { lockMessageSettings } from "@/lib/settings/tuition-reminders";
import type { ChannelText, MessageTypeSettings, SavedSetting, SavedTemplate, TemplateRevision } from "./types";
import { checkTemplateBody, measureTemplate, normalizeTemplateBody, previewTemplate, ZALO_TEMPLATE_ID_PATTERN } from "./validate";
import { offeredMessageTypes } from "@/lib/messaging/absence-messages-flag";

export type MessageTemplatesDeps = { tx?: Tx; request?: AuditRequest };

const run = <T>(ctx: PermissionContext, deps: MessageTemplatesDeps, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  deps.tx ? fn(deps.tx) : withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn);

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

type TextRow = { source: "tenant" | "default"; message_type: MessageType; channel: MessageTemplateChannel; revision: number; body: string; zalo_template_id: string | null };

/** The types the owner can edit: the catalog's, in catalog order, drafts left out. */
const CATALOG_TYPES = MESSAGE_TEMPLATE_SOURCES.filter((s) => isSeededType(s.type));

/**
 * Every message type with its sending mode, switch and the texts in use (AC1). Owner only.
 * Without a settings row a type is automatic and on (defaults row 53).
 */
export async function listMessageTypeSettings(ctx: PermissionContext, deps: MessageTemplatesDeps = {}): Promise<MessageTypeSettings[]> {
  authorize(ctx, "read", "message_templates");
  return run(ctx, deps, async (tx) => {
    const [settings, texts] = await Promise.all([
      rows<{ message_type: MessageType; sending_mode: MessageSendingMode; enabled: boolean; version: number }>(
        tx,
        sql`select message_type, sending_mode, enabled, version from message_setting where tenant_id = ${ctx.tenantId}::uuid`,
      ),
      rows<TextRow>(
        tx,
        sql`select 'tenant' as source, message_type, channel, revision, body, zalo_template_id
              from message_template where tenant_id = ${ctx.tenantId}::uuid and active
            union all
            select 'default', message_type, channel, revision, body, zalo_template_id
              from message_template_default where active`,
      ),
    ]);
    const setting = new Map(settings.map((s) => [s.message_type, s]));
    const text = (type: MessageType, channel: MessageTemplateChannel, source: TextRow["source"]) =>
      texts.find((t) => t.message_type === type && t.channel === channel && t.source === source);
    const channelText = (type: MessageType, channel: MessageTemplateChannel): ChannelText => {
      const own = text(type, channel, "tenant");
      const builtin = text(type, channel, "default");
      const used = own ?? builtin;
      const body = used?.body ?? "";
      return {
        channel,
        source: own ? "override" : "builtin",
        revision: used?.revision ?? 0,
        overrideRevision: own?.revision ?? null,
        body,
        zaloTemplateId: channel === "zalo" ? (used?.zalo_template_id ?? null) : null,
        builtinBody: builtin?.body ?? "",
        preview: previewTemplate(body),
        length: measureTemplate(channel, body),
      };
    };
    const offered = new Set<string>(offeredMessageTypes(CATALOG_TYPES.map((s) => s.type)));
    return CATALOG_TYPES.filter((s) => offered.has(s.type)).map((s): MessageTypeSettings => {
      const type = s.type as MessageType;
      const row = setting.get(type);
      return {
        type,
        i18nKey: s.i18nKey,
        sendingMode: row?.sending_mode ?? "automatic",
        enabled: row?.enabled ?? true,
        version: row ? Number(row.version) : null,
        params: s.params,
        zalo: channelText(type, "zalo"),
        sms: hasSmsText(type) ? channelText(type, "sms") : null,
      };
    });
  });
}

/** One type's settings and texts, or null for a type that has none (unknown, draft). Owner only. */
export async function getMessageTypeSettings(ctx: PermissionContext, type: string, deps: MessageTemplatesDeps = {}): Promise<MessageTypeSettings | null> {
  authorize(ctx, "read", "message_templates");
  if (!(MESSAGE_TYPES as readonly string[]).includes(type)) return null;
  return (await listMessageTypeSettings(ctx, deps)).find((t) => t.type === type) ?? null;
}

/** Every revision of the center's overrides for a type, newest first (the history). Owner only. */
export async function listTemplateRevisions(ctx: PermissionContext, type: MessageType, deps: MessageTemplatesDeps = {}): Promise<TemplateRevision[]> {
  authorize(ctx, "read", "message_templates");
  return run(ctx, deps, async (tx) => {
    const found = await rows<{ channel: MessageTemplateChannel; revision: number; body: string; zalo_template_id: string | null; active: boolean; created_at: string | Date; created_by_name: string | null }>(
      tx,
      sql`select t.channel, t.revision, t.body, t.zalo_template_id, t.active, t.created_at, u.full_name as created_by_name
            from message_template t
            left join app_user u on u.tenant_id = t.tenant_id and u.id = t.created_by
           where t.tenant_id = ${ctx.tenantId}::uuid and t.message_type = ${type}
           order by t.revision desc, t.channel`,
    );
    return found.map((r) => ({
      channel: r.channel,
      revision: Number(r.revision),
      body: r.body,
      zaloTemplateId: r.zalo_template_id,
      active: r.active,
      createdAt: new Date(r.created_at),
      createdByName: r.created_by_name,
    }));
  });
}

const templateKey = z.strictObject({
  type: z.enum(MESSAGE_TYPES),
  channel: z.enum(MESSAGE_TEMPLATE_CHANNELS),
});
const saveTemplateSchema = templateKey.extend({
  body: z.string().max(20000),
  /** Zalo only. Omitted: keep the current id when the text is unchanged, none when it changed. */
  zaloTemplateId: z.string().max(200).nullish(),
  /** The override revision the editor loaded (null: the built-in text was in use). */
  expectedRevision: z.number().int().min(1).nullable(),
});
const resetTemplateSchema = templateKey.extend({ expectedRevision: z.number().int().min(1) });

const lockTemplate = (tx: Tx, tenantId: string, type: string, channel: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`message_template:${tenantId}:${type}:${channel}`}, 0))`);

type Current = { id: string; revision: number; body: string; zalo_template_id: string | null };

async function activeOverride(tx: Tx, tenantId: string, type: MessageType, channel: MessageTemplateChannel): Promise<Current | undefined> {
  const [r] = await rows<Current>(
    tx,
    sql`select id, revision, body, zalo_template_id from message_template
         where tenant_id = ${tenantId}::uuid and message_type = ${type} and channel = ${channel} and active`,
  );
  return r;
}

/**
 * Saves a new revision of a type's text for one channel (AC2). `expectedRevision` must be the
 * active override's revision (null for the built-in), else `conflict.stale`. A save that changes
 * nothing is a no-op. Changing the Zalo text clears the Zalo template id unless a different one is
 * entered in the same save (defaults row 352).
 */
export async function saveMessageTemplate(
  deps: { tx: Tx; request?: AuditRequest },
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<SavedTemplate>> {
  authorize(ctx, "write", "message_templates");
  const parsed = saveTemplateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { type, channel, expectedRevision } = parsed.data;
  if (!isSeededType(type) || (channel === "sms" && !hasSmsText(type))) return fail("validation.invalid");
  const body = normalizeTemplateBody(parsed.data.body);
  const problem = checkTemplateBody(type, channel, body);
  if (problem) return fail(problem.code, { fields: { body: problem.code }, ...(problem.meta ? { meta: problem.meta } : {}) });
  let givenId: string | null | undefined;
  if (parsed.data.zaloTemplateId !== undefined) {
    if (channel !== "zalo") {
      if (parsed.data.zaloTemplateId !== null) return fail("validation.invalid", { fields: { zaloTemplateId: "validation.invalid" } });
    } else {
      const trimmed = parsed.data.zaloTemplateId === null ? "" : parsed.data.zaloTemplateId.trim();
      if (trimmed !== "" && !ZALO_TEMPLATE_ID_PATTERN.test(trimmed)) return fail("template.invalid_zalo_id", { fields: { zaloTemplateId: "template.invalid_zalo_id" } });
      givenId = trimmed === "" ? null : trimmed;
    }
  }
  const { tx } = deps;
  await lockTemplate(tx, ctx.tenantId, type, channel);
  const current = await activeOverride(tx, ctx.tenantId, type, channel);
  if ((current?.revision ?? null) !== expectedRevision) return fail("conflict.stale");
  const [builtin] = await rows<{ body: string; zalo_template_id: string | null }>(
    tx,
    sql`select body, zalo_template_id from message_template_default where message_type = ${type} and channel = ${channel} and active`,
  );
  const before = current ?? builtin;
  const wordingChanged = before?.body !== body;
  let zaloTemplateId: string | null = null;
  if (channel === "zalo") {
    const oldId = before?.zalo_template_id ?? null;
    if (wordingChanged) zaloTemplateId = givenId !== undefined && givenId !== oldId ? givenId : null;
    else zaloTemplateId = givenId === undefined ? oldId : givenId;
  }
  const providerTemplateChanged = channel === "zalo" && zaloTemplateId !== (before?.zalo_template_id ?? null);
  if (!wordingChanged && !providerTemplateChanged) return ok({ changed: false, revision: current?.revision ?? null });
  await tx.execute(
    sql`update message_template set active = false
         where tenant_id = ${ctx.tenantId}::uuid and message_type = ${type} and channel = ${channel} and active`,
  );
  const [next] = await rows<{ id: string; revision: number }>(
    tx,
    sql`insert into message_template (tenant_id, message_type, channel, revision, body, parameters, zalo_template_id, active, created_by)
        select ${ctx.tenantId}::uuid, ${type}, ${channel}, coalesce(max(revision), 0) + 1, ${body},
               ${sql.raw("ARRAY[")}${sql.join(placeholders(body).map((p) => sql`${p}`), sql`, `)}${sql.raw("]::text[]")}, ${zaloTemplateId}, true, ${ctx.userId}::uuid
          from message_template
         where tenant_id = ${ctx.tenantId}::uuid and message_type = ${type} and channel = ${channel}
        returning id, revision`,
  );
  await writeAudit(tx, {
    action: "message_template.saved",
    entityType: "message_template",
    entityId: next.id,
    metadata: { type, channel, revision: Number(next.revision), wordingChanged, providerTemplateChanged },
    request: deps.request,
  });
  return ok({ changed: true, revision: Number(next.revision) });
}

/** Back to the built-in text of a type and channel: the active override is switched off (AC2). */
export async function resetMessageTemplate(
  deps: { tx: Tx; request?: AuditRequest },
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ revision: number }>> {
  authorize(ctx, "write", "message_templates");
  const parsed = resetTemplateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { type, channel, expectedRevision } = parsed.data;
  const { tx } = deps;
  await lockTemplate(tx, ctx.tenantId, type, channel);
  const current = await activeOverride(tx, ctx.tenantId, type, channel);
  if (!current || current.revision !== expectedRevision) return fail("conflict.stale");
  await tx.execute(sql`update message_template set active = false where id = ${current.id}::uuid and tenant_id = ${ctx.tenantId}::uuid`);
  await writeAudit(tx, {
    action: "message_template.reset",
    entityType: "message_template",
    entityId: current.id,
    metadata: { type, channel, revision: Number(current.revision) },
    request: deps.request,
  });
  return ok({ revision: Number(current.revision) });
}

const saveSettingSchema = z.strictObject({
  type: z.enum(MESSAGE_TYPES),
  sendingMode: z.enum(MESSAGE_SENDING_MODES),
  enabled: z.boolean(),
  /** The row's version the editor loaded; null when it showed the defaults (no row). */
  expectedVersion: z.number().int().min(1).nullable(),
});

/**
 * Sending mode and on/off of one type (AC3). Applies to messages filed afterwards. The same rows
 * and lock as Center rules' "Nhắc học phí" switch. One `message_setting.changed` entry with the
 * old and new mode.
 */
export async function saveMessageSetting(
  deps: { tx: Tx; request?: AuditRequest },
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<SavedSetting>> {
  authorize(ctx, "write", "message_templates");
  const parsed = saveSettingSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { type, sendingMode, enabled, expectedVersion } = parsed.data;
  if (!isSeededType(type)) return fail("validation.invalid");
  // 0191 (#678): an approved question would reach the parent too late (CHECK message_setting_automatic_only_check).
  if (sendingMode !== "automatic" && (AUTOMATIC_ONLY_MESSAGE_TYPES as readonly MessageType[]).includes(type)) return fail("validation.invalid");
  const { tx } = deps;
  await lockMessageSettings(tx, ctx.tenantId);
  const [row] = await rows<{ sending_mode: MessageSendingMode; enabled: boolean; version: number }>(
    tx,
    sql`select sending_mode, enabled, version from message_setting where tenant_id = ${ctx.tenantId}::uuid and message_type = ${type}`,
  );
  if ((row ? Number(row.version) : null) !== expectedVersion) return fail("conflict.stale");
  const oldMode = row?.sending_mode ?? "automatic";
  const oldEnabled = row?.enabled ?? true;
  if (row && oldMode === sendingMode && oldEnabled === enabled) return ok({ changed: false, version: Number(row.version) });
  if (!row && sendingMode === "automatic" && enabled) return ok({ changed: false, version: null });
  let version = 1;
  if (row) {
    const [u] = await rows<{ version: number }>(
      tx,
      sql`update message_setting set sending_mode = ${sendingMode}, enabled = ${enabled}, updated_by = ${ctx.userId}::uuid, version = version + 1
           where tenant_id = ${ctx.tenantId}::uuid and message_type = ${type} returning version`,
    );
    version = Number(u.version);
  } else {
    await tx.execute(
      sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
          values (${ctx.tenantId}::uuid, ${type}, ${sendingMode}, ${enabled}, ${ctx.userId}::uuid)`,
    );
  }
  await writeAudit(tx, {
    action: "message_setting.changed",
    entityType: "message_setting",
    entityId: type,
    metadata: { type, oldEnabled, newEnabled: enabled, oldMode, newMode: sendingMode },
    request: deps.request,
  });
  return ok({ changed: true, version });
}
