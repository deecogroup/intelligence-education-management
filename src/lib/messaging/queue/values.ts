// Template values of one message (issue #80 AC7, ADR 0011 §4): the worker maps what
// app_message_render_values returned to the named parameters of the templates (params.ts),
// formatted the shared way (glossary "Formatting rules"), and renders the text.
import { MESSAGE_TEXT_MAX, type MessageRecipientKind } from "@/db/schema";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { GREETINGS, isTemplateParamName, type TemplateParamName } from "@/lib/messaging/templates/params";
import { TemplateRenderError, placeholders, renderTemplate } from "@/lib/messaging/templates/render";

/** One row of app_message_render_values (0033), as the worker reads it (dates as text). */
export type RenderValues = {
  relatedOk: boolean;
  /**
   * 0037: the message is no longer due (an absent notice whose student is no longer marked
   * absent, or whose absence was reported). The worker cancels it without sending.
   */
  cancelled: boolean;
  centerName: string | null;
  studentName: string | null;
  className: string | null;
  branchName: string | null;
  /** UTC instant, ISO 8601. */
  sessionStartsAt: string | null;
  previousStartsAt: string | null;
  /** Local calendar dates `YYYY-MM-DD`. */
  dueDate: string | null;
  absenceFrom: string | null;
  absenceTo: string | null;
  courseName: string | null;
  amountDueVnd: number | null;
  paymentDueDate: string | null;
  sessionsLeft: number | null;
  portalAccountId: string | null;
  /** 0043: the session the portal lesson page takes (lesson_report_ready, homework_reminder), else null. */
  classSessionId: string | null;
};

export type ValuesContext = {
  recipientKind: MessageRecipientKind;
  /** The tenant's time zone (app_message_rules().time_zone). */
  timeZone: string;
  /**
   * `message.params`: values a system job computed (staff requests always carry `{}`). They only
   * fill parameters the render read left empty, never names read from the records, the
   * greeting or the link.
   */
  params: unknown;
  /** The `{lien_ket}` address, or null when none can be built (see deliver.ts). */
  link: string | null;
};

type Values = Partial<Record<TemplateParamName, string | null>>;

/** `dd/MM/yyyy` and `HH:mm` of an instant in the tenant's time zone. */
function localDateAndTime(iso: string | null, timeZone: string): [string | null, string | null] {
  if (!iso) return [null, null];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return [null, null];
  const [date, time] = formatDateTime(d, timeZone).split(" ");
  return [date, time];
}

const dateOrNull = (v: string | null) => (v ? formatDate(v) : null);

/** Parameters only the worker fills: a job's params can never set them. */
const WORKER_ONLY: ReadonlySet<TemplateParamName> = new Set(["loi_chao", "lien_ket"]);

/** Every template parameter's value for this message; null where it is not available. */
export function templateValues(v: RenderValues, ctx: ValuesContext): Values {
  const [ngay, gio] = localDateAndTime(v.sessionStartsAt, ctx.timeZone);
  const [ngayCu, gioCu] = localDateAndTime(v.previousStartsAt, ctx.timeZone);
  const values: Values = {
    loi_chao: GREETINGS[ctx.recipientKind],
    ten_trung_tam: v.centerName,
    ten_hoc_vien: v.studentName,
    ten_lop: v.className,
    ten_khoa_hoc: v.courseName,
    ten_chi_nhanh: v.branchName,
    ngay,
    gio,
    ngay_moi: ngay,
    gio_moi: gio,
    ngay_cu: ngayCu,
    gio_cu: gioCu,
    tu_ngay: dateOrNull(v.absenceFrom),
    den_ngay: dateOrNull(v.absenceTo),
    han_nop: dateOrNull(v.dueDate),
    han_dong: dateOrNull(v.paymentDueDate),
    so_tien: v.amountDueVnd === null ? null : formatVnd(v.amountDueVnd),
    so_buoi: v.sessionsLeft === null ? null : String(v.sessionsLeft),
    lien_ket: ctx.link,
  };
  if (ctx.params && typeof ctx.params === "object" && !Array.isArray(ctx.params)) {
    for (const [name, value] of Object.entries(ctx.params as Record<string, unknown>)) {
      if (!isTemplateParamName(name) || WORKER_ONLY.has(name) || typeof value !== "string") continue;
      if (values[name] === null || values[name] === undefined) values[name] = value;
    }
  }
  return values;
}

export type RenderResult = { ok: true; text: string } | { ok: false; error: "value_missing"; param: string };

/**
 * Renders a template body with the message's values. `value_missing` when a placeholder has no
 * value (also an unknown placeholder in a center's override), when a date, amount or link is
 * longer than its declared maximum, or when the text would exceed MESSAGE_TEXT_MAX.
 */
export function renderMessage(body: string, values: Values): RenderResult {
  const filled: Record<string, string> = {};
  for (const name of placeholders(body)) {
    const value = isTemplateParamName(name) ? values[name] : undefined;
    if (typeof value !== "string" || value.trim() === "") return { ok: false, error: "value_missing", param: name };
    filled[name] = value;
  }
  try {
    const text = renderTemplate(body, filled);
    if ([...text].length > MESSAGE_TEXT_MAX) return { ok: false, error: "value_missing", param: "text" };
    return { ok: true, text };
  } catch (e) {
    if (e instanceof TemplateRenderError) return { ok: false, error: "value_missing", param: e.param };
    throw e;
  }
}
