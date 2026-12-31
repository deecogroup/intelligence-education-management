import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AuditChange, AuditLogRow, AuditValue, AuditValueKind } from "@/features/audit-log/types";
import { valueLabelNamespace } from "@/features/audit-log/changes";
import { isSettingKey, settingLabelKey } from "@/lib/settings/registry";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// The entries of the audit log (issue #180 AC1, AC2): a table from the lg breakpoint, cards below
// it (375 px). Time in the tenant's zone, who, what, which record, which branch, and the old and
// new values when the entry has them (hidden, with a note, when the viewer may not read them).
// Never the IP address, user agent or request id.
export type AuditListView = { timeZone: string };

const FIELD_LABEL = /^[A-Za-z]+$/;

function useParts() {
  const t = useTranslations("auditLog");
  const name = (a: string) => (t.has(`action.${a.replace(/\./g, "_")}`) ? t(`action.${a.replace(/\./g, "_")}`) : a);
  return {
    t,
    action: (r: AuditLogRow) => (r.supportView ? t("supportScreen", { action: name(r.action), screen: t(`supportView.${r.supportView}`) }) : name(r.action)),
    record: (r: AuditLogRow) => {
      const type = t.has(`entity.${r.entityType}`) ? t(`entity.${r.entityType}`) : r.entityType;
      return r.entityId ? { type, id: r.entityId.length > 8 ? r.entityId.slice(0, 8) : r.entityId } : { type, id: null };
    },
  };
}

function Actor({ row }: { row: AuditLogRow }) {
  const t = useTranslations("auditLog");
  const a = row.actor;
  if (a.type === "user") return <span data-testid="audit-actor">{a.name ?? t("actor.deletedUser")}</span>;
  return (
    <Badge variant={a.type === "platform" ? "warning" : "outline"} data-testid="audit-actor" data-actor={a.type}>
      {a.type === "platform" && a.supportCode ? t("actor.platformCode", { code: a.supportCode }) : t(`actor.${a.type}`)}
    </Badge>
  );
}

function Value({ value, kind, timeZone, namespace }: { value: AuditValue; kind: AuditValueKind; timeZone: string; namespace: string | null }) {
  const t = useTranslations("auditLog");
  const all = useTranslations();
  if (value === null) return <span className="text-muted-foreground">{t("changes.none")}</span>;
  if (typeof value === "boolean") return <>{value ? t("changes.yes") : t("changes.no")}</>;
  if (kind === "money" && typeof value === "number") return <span className="tabular-nums">{formatVnd(value)}</span>;
  if (kind === "instant" && typeof value === "string") {
    const at = new Date(value);
    if (!Number.isNaN(at.getTime())) return <span className="tabular-nums">{formatDateTime(at, timeZone)}</span>;
  }
  if (kind === "date" && typeof value === "string") return <span className="tabular-nums">{formatDate(value)}</span>;
  if (namespace && typeof value === "string" && /^[a-z_]+$/.test(value) && all.has(`${namespace}.${value}`)) return <>{all(`${namespace}.${value}`)}</>;
  return <>{String(value)}</>;
}

function Changes({ row, view }: { row: AuditLogRow; view: AuditListView }) {
  const t = useTranslations("auditLog");
  const all = useTranslations();
  if (row.masked) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="audit-masked">
        {t("changes.masked")}
      </p>
    );
  }
  if (row.changes.length === 0) return null;
  const label = (c: AuditChange) => {
    if (row.action === "setting.changed" && isSettingKey(c.field)) {
      return all.has(settingLabelKey(c.field)) ? all(settingLabelKey(c.field)) : `${t("fields.otherSetting")}: ${c.field}`;
    }
    if (row.action === "setting.changed") return `${t("fields.otherSetting")}: ${c.field}`;
    return FIELD_LABEL.test(c.field) && t.has(`fields.${c.field}`) ? t(`fields.${c.field}`) : c.field;
  };
  return (
    <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs" data-testid="audit-changes">
      {row.changes.map((c) => (
        <div key={c.field} className="col-span-2 grid grid-cols-subgrid" data-testid="audit-change">
          <dt className="text-muted-foreground break-words">{label(c)}</dt>
          <dd className="break-words">
            <span className="sr-only">{t("changes.old")}: </span>
            <span data-testid="audit-old">
              <Value value={c.before} kind={c.kind} timeZone={view.timeZone} namespace={valueLabelNamespace(row.entityType, c.field)} />
            </span>
            <span aria-hidden> → </span>
            <span className="sr-only">, {t("changes.new")}: </span>
            <span data-testid="audit-new" className="font-medium">
              <Value value={c.after} kind={c.kind} timeZone={view.timeZone} namespace={valueLabelNamespace(row.entityType, c.field)} />
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function AuditTable({ rows, view }: { rows: AuditLogRow[]; view: AuditListView }) {
  const { t, action, record } = useParts();
  return (
    <div className="hidden lg:block" data-testid="audit-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="whitespace-normal">{t("columns.time")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.user")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.action")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.record")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.branch")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const rec = record(r);
            return (
              <TableRow key={r.id} data-testid="audit-row" data-action={r.action}>
                <TableCell className="align-top tabular-nums">{formatDateTime(r.occurredAt, view.timeZone)}</TableCell>
                <TableCell className="align-top whitespace-normal">
                  <Actor row={r} />
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  <span className="break-words">{action(r)}</span>
                  <Changes row={r} view={view} />
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  {rec.type}
                  {rec.id ? <span className="block text-xs text-muted-foreground tabular-nums">{rec.id}</span> : null}
                </TableCell>
                <TableCell className="align-top whitespace-normal">{r.branchName ?? <span className="text-muted-foreground">{t("noBranch")}</span>}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export function AuditCards({ rows, view }: { rows: AuditLogRow[]; view: AuditListView }) {
  const { t, action, record } = useParts();
  return (
    <ul className="flex flex-col gap-3 lg:hidden" data-testid="audit-cards">
      {rows.map((r) => {
        const rec = record(r);
        return (
          <li key={r.id} className="flex flex-col gap-2 rounded-lg border p-4" data-testid="audit-card" data-action={r.action}>
            <header className="min-w-0">
              <p className="font-medium break-words">{action(r)}</p>
              <p className="text-sm text-muted-foreground tabular-nums">{formatDateTime(r.occurredAt, view.timeZone)}</p>
            </header>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t("columns.user")}</dt>
              <dd className="break-words">
                <Actor row={r} />
              </dd>
              <dt className="text-muted-foreground">{t("columns.record")}</dt>
              <dd className="break-words">
                {rec.type}
                {rec.id ? <span className="ml-1 text-xs text-muted-foreground tabular-nums">{rec.id}</span> : null}
              </dd>
              <dt className="text-muted-foreground">{t("columns.branch")}</dt>
              <dd className="break-words">{r.branchName ?? t("noBranch")}</dd>
            </dl>
            <Changes row={r} view={view} />
          </li>
        );
      })}
    </ul>
  );
}
