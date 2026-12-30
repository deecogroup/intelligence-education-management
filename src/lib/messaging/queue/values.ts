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
  /** 0133 (schedule_change): kind of the first changed session: moved, cancelled, added, room or teacher; 0168: class_room, class_teacher, class_schedule, class_start or class_several for a class save; else null. */
  changeKind: string | null;
  /** How many sessions the message covers (the first one is described); null for other types. */
  changeCount: number | null;
  /** Room after the change (moved and room kinds); null when none or not a schedule change. */
  roomName: string | null;
  /** 0135 (class_change): the class the student moved out of; null for other types. */
  previousClassName: string | null;
  /**
   * 0139 (renewal_reminder), filled by the worker from the renewal offer (never read from the
   * message row, never stored): the course offered, the current course's last day, and the early
   * offer's first and last day (null without an early-renewal discount). `amountDueVnd` carries
   * the offer's amount and `sessionsLeft` the current course's sessions left (null for months).
   */
  nextCourseName?: string | null;
  courseEndsOn?: string | null;
  offerFrom?: string | null;
  offerTo?: string | null;
  offerOpensLater?: boolean;
  /** 0144 (homework_reminder): how many exercises the reminder lists and their titles; null for other types. */
  exerciseCount?: number | null;
  exerciseTitles?: readonly string[] | null;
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
  /** The address of `{lien_ket_zalo}` (the Zalo invitation, #137); absent for every other message. */
  zaloLink?: string | null;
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
const WORKER_ONLY: ReadonlySet<TemplateParamName> = new Set(["lien_ket_zalo", "loi_chao", "lien_ket", "ten_khoa_hoc_tiep", "thoi_han_khoa", "han_uu_dai", "bai_tap"]);

/** Longest `thay_doi` (TEMPLATE_PARAMS.thay_doi.maxLength). */
const THAY_DOI_MAX = 30;

/** The short phrase for the first change by kind (see params.ts `thay_doi`); null for an unknown kind. */
export function changePhrase(kind: string | null, count: number | null, oldDate: string | null, oldTime: string | null): string | null {
  const others = Math.max((count ?? 1) - 1, 0);
  let base: string | null;
  switch (kind) {
    case "moved":
      // The old time only when it is the whole story; with more sessions the text stays short.
      base = others === 0 && oldDate && oldTime ? `đã dời từ ${oldTime} ngày ${oldDate.slice(0, 5)}` : "đã dời";
      break;
    case "cancelled":
      base = "đã hủy";
      break;
    case "added":
      base = "buổi học thêm";
      break;
    case "room":
      base = "đổi phòng học";
      break;
    case "teacher":
      base = "đổi giáo viên";
      break;
    // A class save (0168, #399): {gio} {ngay} are the first lesson it applies to. One item, no "và N buổi khác".
    case "class_room":
      return "đổi phòng học từ buổi này";
    case "class_teacher":
      return "đổi giáo viên từ buổi này";
    case "class_schedule":
      return "theo lịch học hằng tuần mới";
    case "class_start":
      return "theo ngày khai giảng mới";
    case "class_several":
      return "đổi thông tin lớp từ buổi này";
    default:
      return null;
  }
  const phrase = others === 0 ? base : `${base} và ${others > 99 ? "99+" : others} buổi khác`;
  return [...phrase].length <= THAY_DOI_MAX ? phrase : base;
}

/** Longest `bai_tap` (TEMPLATE_PARAMS.bai_tap.maxLength). */
const BAI_TAP_MAX = 30;
/** Longest `ten_lop` (TEMPLATE_PARAMS.ten_lop.maxLength). */
const TEN_LOP_MAX = 30;

const len = (s: string) => [...s].length;

/**
 * Names joined with ", " as far as they fit `max` characters, then "<more>" with the number left
 * out; null when not even one name fits with its suffix.
 */
function fitList(items: readonly string[], max: number, more: (n: number) => string): string | null {
  const all = items.join(", ");
  if (len(all) <= max) return all;
  for (let k = items.length - 1; k >= 1; k -= 1) {
    const phrase = `${items.slice(0, k).join(", ")} ${more(items.length - k)}`;
    if (len(phrase) <= max) return phrase;
  }
  return null;
}

/**
 * The homework of a reminder (see params.ts `bai_tap`): every title when they fit, else the
 * first ones and "và N bài khác", else the count ("3 bài tập"). Null when there are no exercises.
 */
export function homeworkPhrase(count: number | null, titles: readonly string[] | null): string | null {
  if (count === null || count <= 0) return null;
  const clean = (titles ?? []).map((t) => t.trim()).filter((t) => t !== "");
  const fitted = clean.length === count ? fitList(clean, BAI_TAP_MAX, (n) => `và ${n > 99 ? "99+" : n} bài khác`) : null;
  return fitted ?? `${count > 99 ? "99+" : count} bài tập`;
}

/**
 * The class names of a homework reminder (joined with ", " by the render read) cut to
 * `ten_lop`'s maximum: whole names and "và N lớp khác", never a name cut in the middle unless
 * a single name is itself too long.
 */
export function classNamesPhrase(joined: string | null): string | null {
  if (joined === null || joined.trim() === "") return null;
  if (len(joined) <= TEN_LOP_MAX) return joined;
  const names = joined.split(", ").filter((n) => n !== "");
  const fitted = names.length > 1 ? fitList(names, TEN_LOP_MAX, (n) => `và ${n} lớp khác`) : null;
  return fitted ?? `${[...names[0]].slice(0, TEN_LOP_MAX - 1).join("")}…`;
}

/** `còn lại N buổi` for a course counted in sessions, else `kết thúc ngày …`; null when neither is known. */
export function courseStandingPhrase(sessionsLeft: number | null, endsOn: string | null): string | null {
  if (sessionsLeft !== null) return `còn lại ${sessionsLeft} buổi`;
  return endsOn ? `kết thúc ngày ${formatDate(endsOn)}` : null;
}

/** The period the renewal amount holds (see params.ts `han_uu_dai`); null when the offer has no price. */
export function offerPeriodPhrase(amountVnd: number | null, from: string | null, to: string | null, opensLater: boolean): string | null {
  if (amountVnd === null) return null;
  if (!to) return "theo bảng học phí hiện hành";
  if (opensLater && from) return `từ ${formatDate(from).slice(0, 5)} đến ${formatDate(to)}`;
  return `đến hết ngày ${formatDate(to)}`;
}

/** Every template parameter's value for this message; null where it is not available. */
export function templateValues(v: RenderValues, ctx: ValuesContext): Values {
  const [newDate, newTime] = localDateAndTime(v.sessionStartsAt, ctx.timeZone);
  const [ngayCu, gioCu] = localDateAndTime(v.previousStartsAt, ctx.timeZone);
  // A schedule change: the session's own time is the new one, or the old one when cancelled (no new time).
  const [ngay, gio] = v.changeKind !== null && newDate === null ? [ngayCu, gioCu] : [newDate, newTime];
  const homework = v.exerciseCount !== undefined && v.exerciseCount !== null;
  const values: Values = {
    loi_chao: GREETINGS[ctx.recipientKind],
    ten_trung_tam: v.centerName,
    ten_hoc_vien: v.studentName,
    ten_lop: homework ? classNamesPhrase(v.className) : v.className,
    ten_lop_cu: v.previousClassName,
    ten_khoa_hoc: v.courseName,
    ten_chi_nhanh: v.branchName,
    ngay,
    gio,
    ngay_moi: newDate,
    gio_moi: newTime,
    ngay_cu: ngayCu,
    gio_cu: gioCu,
    tu_ngay: dateOrNull(v.absenceFrom),
    den_ngay: dateOrNull(v.absenceTo),
    han_nop: dateOrNull(v.dueDate),
    han_dong: dateOrNull(v.paymentDueDate),
    so_tien: v.amountDueVnd === null ? null : formatVnd(v.amountDueVnd),
    so_buoi: v.sessionsLeft === null ? null : String(v.sessionsLeft),
    thay_doi: changePhrase(v.changeKind, v.changeCount, ngayCu, gioCu),
    phong: v.roomName,
    so_thay_doi_khac: v.changeCount === null ? null : String(Math.max(v.changeCount - 1, 0)),
    lien_ket: ctx.link,
    lien_ket_zalo: ctx.zaloLink ?? null,
    ten_khoa_hoc_tiep: v.nextCourseName ?? null,
    thoi_han_khoa: courseStandingPhrase(v.sessionsLeft, v.courseEndsOn ?? null),
    bai_tap: homework ? homeworkPhrase(v.exerciseCount ?? null, v.exerciseTitles ?? null) : null,
    han_uu_dai: offerPeriodPhrase(v.nextCourseName ? v.amountDueVnd : null, v.offerFrom ?? null, v.offerTo ?? null, v.offerOpensLater === true),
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
