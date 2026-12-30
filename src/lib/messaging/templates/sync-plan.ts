// What the template sync (scripts/db/message-templates.mts) must do to make
// message_template_default match the catalog. Pure, so it is unit-tested without a database.
//
// Rules (ADR 0011, trigger message_template_guard): a stored revision never changes except
// `active`. A changed text is a NEW revision (highest + 1) that becomes active, the previous
// active one is switched off. Going back to a text that is already stored re-activates that
// revision instead of copying it. A type and channel no longer in the catalog is switched off.
// Nothing is ever deleted: sent messages reference revisions.
import type { MessageTemplateChannel, MessageType } from "@/db/schema";
import { MESSAGE_TEMPLATE_SOURCES, TEMPLATE_CHANNELS, isSeededType } from "./catalog";
import { placeholders } from "./render";

export type DesiredDefault = {
  messageType: MessageType;
  channel: MessageTemplateChannel;
  body: string;
  parameters: string[];
};

export type StoredDefault = DesiredDefault & {
  id: string;
  revision: number;
  zaloTemplateId: string | null;
  active: boolean;
};

export type SyncAction =
  | { kind: "deactivate"; id: string; messageType: MessageType; channel: MessageTemplateChannel; revision: number }
  | { kind: "activate"; id: string; messageType: MessageType; channel: MessageTemplateChannel; revision: number }
  | ({ kind: "insert"; revision: number } & DesiredDefault);

/** The rows the catalog asks for: one per seeded type and channel it has a text for; parameters in order of use. */
export function desiredDefaults(sources = MESSAGE_TEMPLATE_SOURCES): DesiredDefault[] {
  return sources.flatMap((s) =>
    isSeededType(s.type)
      ? TEMPLATE_CHANNELS.flatMap((channel) => {
          const body = s[channel];
          return body === null ? [] : [{ messageType: s.type as MessageType, channel, body, parameters: placeholders(body) }];
        })
      : [],
  );
}

/**
 * Built-in defaults NEVER carry a Zalo template id: a ZNS template is registered per Official
 * Account, so its id goes on the center's override (`message_template.zalo_template_id`), and
 * the sync inserts defaults without one (DesiredDefault has no such field; planTemplateSync
 * asserts it). A stored default WITH an id was therefore set by hand outside the sync: it is
 * never treated as the same text, so the sync switches it off rather than adopting it, and
 * re-activating it is a deliberate manual step.
 */
const sameText = (a: DesiredDefault, b: StoredDefault) =>
  b.zaloTemplateId === null &&
  a.body === b.body &&
  a.parameters.length === b.parameters.length &&
  a.parameters.every((p, i) => p === b.parameters[i]);

/**
 * Actions in a safe order for the partial unique index on active rows: within a type and
 * channel, switching off comes before switching on or inserting.
 */
export function planTemplateSync(desired: readonly DesiredDefault[], stored: readonly StoredDefault[]): SyncAction[] {
  const key = (t: string, c: string) => `${t}\u0000${c}`;
  const byKey = new Map<string, StoredDefault[]>();
  for (const row of stored) {
    const k = key(row.messageType, row.channel);
    byKey.set(k, [...(byKey.get(k) ?? []), row]);
  }
  const actions: SyncAction[] = [];
  const ref = (r: StoredDefault) => ({ id: r.id, messageType: r.messageType, channel: r.channel, revision: r.revision });
  const wanted = new Set<string>();
  for (const d of desired) {
    const k = key(d.messageType, d.channel);
    if (wanted.has(k)) throw new Error(`duplicate template ${d.messageType}/${d.channel}`);
    wanted.add(k);
    if ("zaloTemplateId" in d) throw new Error(`built-in default ${d.messageType}/${d.channel} must not carry a Zalo template id`);
    const rows = byKey.get(k) ?? [];
    const active = rows.filter((r) => r.active);
    if (active.length === 1 && sameText(d, active[0])) continue;
    for (const r of active) actions.push({ kind: "deactivate", ...ref(r) });
    const match = rows.filter((r) => !r.active && sameText(d, r)).sort((a, b) => b.revision - a.revision)[0];
    if (match) {
      actions.push({ kind: "activate", ...ref(match) });
    } else {
      const revision = rows.reduce((max, r) => Math.max(max, r.revision), 0) + 1;
      actions.push({ kind: "insert", revision, ...d, parameters: [...d.parameters] });
    }
  }
  for (const [k, rows] of byKey) {
    if (wanted.has(k)) continue;
    for (const r of rows) if (r.active) actions.push({ kind: "deactivate", ...ref(r) });
  }
  return actions;
}
