// Built-in Vietnamese message templates (issue #82): THE single source.
//
// Generated from this file (`pnpm content:messages`, checked by catalog.test.ts):
//   - docs/content/messages/<type>.md and docs/content/messages/README.md
//   - the `messageTemplates.greeting` and `messageTemplates.types` keys of messages/vi.json
// Synced from this file into message_template_default by scripts/db/message-templates.mts,
// which `pnpm db:migrate` runs after the migrations (new revision when a text changes, never an
// edit of a stored revision; ADR 0011).
//
// Wording rules: docs/content/copy-guidelines.md and glossary.md. Parameters: params.ts.
// Changing a text here and deploying adds a new revision for every center that has not
// overridden that type and channel: the owner reviews wording changes (issue #82).
import { MESSAGE_TEMPLATE_CHANNELS, MESSAGE_TYPES, type MessageRelatedType, type MessageTemplateChannel, type MessageType } from "@/db/schema";
import type { TemplateParamName } from "./params";

/** Types written as content only, not yet in the message_type CHECK list of 0030. */
export const DRAFT_MESSAGE_TYPES = ["weekly_owner_summary"] as const;
export type DraftMessageType = (typeof DRAFT_MESSAGE_TYPES)[number];

export type TemplateAudience = "guardian_or_student" | "guardian" | "owner";

export type MessageTemplateSource = {
  type: MessageType | DraftMessageType;
  /** camelCase key under `messageTemplates.types` in messages/vi.json. */
  i18nKey: string;
  /** Vietnamese name of the message type (settings, template editor, message log). */
  name: string;
  /** English: when the message is sent and by what (docs only). */
  trigger: string;
  /** The record the message is about (`message.related_type`); null for drafts. */
  relatedType: MessageRelatedType | null;
  audience: TemplateAudience;
  /** Every parameter the texts use; the checks require each to appear in at least one. */
  params: readonly TemplateParamName[];
  /** Zalo ZNS text. Lines are separated by "\n". */
  zalo: string;
  /** SMS fallback, one paragraph, with diacritics (defaults row 26). Null: the message goes by Zalo only. */
  sms: string | null;
  /** English open points for the owner or other stories (docs only). */
  notes?: readonly string[];
};

const CLOSING = "Trân trọng,\n{ten_trung_tam}";

/** Why an SMS text has no `{lien_ket}` (code review of #82). */
const SMS_NO_LINK =
  "SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).";

export const MESSAGE_TEMPLATE_SOURCES = [
  {
    type: "absent_notice",
    i18nKey: "absentNotice",
    name: "Thông báo vắng mặt",
    trigger:
      "Attendance saved with the student marked absent and no absence report for the session (attendance, #41 / #80).",
    relatedType: "class_session",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop", "gio", "ngay", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin thông báo học viên {ten_hoc_vien} vắng mặt tại buổi học lớp {ten_lop} lúc {gio} ngày {ngay}.",
      "Nếu thông tin chưa đúng, vui lòng liên hệ trung tâm.",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Học viên {ten_hoc_vien} vắng mặt tại buổi học lớp {ten_lop} lúc {gio} ngày {ngay}. Nếu thông tin chưa đúng, vui lòng liên hệ trung tâm.",
    notes: [
      "No portal link: the portal does not show attendance yet (defaults row 93). Add `{lien_ket}` as a new revision when it does.",
      "Replies to this message arrive with inbound messages (week 4); until then the text asks the family to contact the center.",
    ],
  },
  {
    type: "absence_confirmation",
    i18nKey: "absenceConfirmation",
    name: "Xác nhận báo vắng",
    trigger: "A parent's absence report (one session, or a date range) is recorded; one message per report.",
    relatedType: "absence_report",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "tu_ngay", "den_ngay", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm đã nhận được báo vắng của học viên {ten_hoc_vien} từ ngày {tu_ngay} đến ngày {den_ngay}.",
      "Trung tâm xin cảm ơn.",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Đã nhận được báo vắng của học viên {ten_hoc_vien} từ ngày {tu_ngay} đến ngày {den_ngay}. Xin cảm ơn.",
    notes: [
      "One confirmation per absence report, whatever the number of sessions it covers: the text names the report's date range (`absence_report.from_date`/`to_date`), not a class or time, so a report for several days or classes is confirmed once. A report for one session or one day sends the same date twice (\"từ ngày 10/12/2026 đến ngày 10/12/2026\"). Whether a single-day variant naming the class and time is wanted is an open question (defaults row 96).",
      "The text confirms receipt only. It does not promise a make-up session or say whether the absence counts as excused: those depend on the center's rules and come in the make-up confirmation.",
    ],
  },
  {
    type: "absence_follow_up",
    i18nKey: "absenceFollowUp",
    name: "Hỏi thêm về báo vắng",
    trigger: "A parent's Zalo message about an absence does not say which student, which days or why (#136, ADR 0030); at most two per conversation.",
    relatedType: "absence_conversation",
    audience: "guardian",
    params: ["thong_tin_thieu", "ten_trung_tam"],
    zalo: [
      "Kính gửi Quý phụ huynh,",
      "Trung tâm đã nhận được tin nhắn báo vắng. Để ghi nhận, trung tâm cần biết thêm: {thong_tin_thieu}.",
      "Vui lòng chọn một nút bên dưới hoặc trả lời tin nhắn này.",
      CLOSING,
    ].join("\n"),
    sms: null,
    notes: [
      "Zalo only, no SMS text: an SMS has no buttons and cannot be answered (ADR 0030 §6). Sent as a direct answer to the parent who wrote, so no Zalo template id is needed.",
      "Never names a student: the message may be asking which one. The buttons are added by the worker and are not part of the text.",
      "The missing fields use the absence words (\"ngày vắng\"), not \"ngày nghỉ\", which is a center holiday (glossary).",
    ],
  },
  {
    type: "lesson_report_ready",
    i18nKey: "lessonReportReady",
    name: "Thông báo báo cáo buổi học",
    trigger: "A lesson report is saved and visible to the family. Not sent for a trial place (defaults row 420).",
    relatedType: "lesson_report",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_lop", "ngay", "ten_hoc_vien", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Báo cáo buổi học lớp {ten_lop} ngày {ngay} của học viên {ten_hoc_vien} đã có trên cổng thông tin.",
      "Xem báo cáo buổi học: {lien_ket}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Đã có báo cáo buổi học lớp {ten_lop} ngày {ngay} của học viên {ten_hoc_vien} trên cổng thông tin.",
    notes: [SMS_NO_LINK],
  },
  {
    type: "homework_reminder",
    i18nKey: "homeworkReminder",
    name: "Nhắc bài tập về nhà",
    trigger: "Before the due date of homework that is not yet handed in (timing is a tenant setting).",
    relatedType: "exercise",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop", "han_nop", "bai_tap", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin nhắc: học viên {ten_hoc_vien} có bài tập về nhà lớp {ten_lop}, hạn nộp ngày {han_nop}.",
      "Gồm: {bai_tap}.",
      "Nếu đã nộp, vui lòng bỏ qua tin nhắn này.",
      "Xem bài tập: {lien_ket}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Học viên {ten_hoc_vien} có bài tập về nhà lớp {ten_lop}, hạn nộp ngày {han_nop}. Gồm: {bai_tap}. Nếu đã nộp, vui lòng bỏ qua tin nhắn này.",
    notes: [SMS_NO_LINK],
  },
  {
    type: "payment_reminder",
    i18nKey: "paymentReminder",
    name: "Nhắc đóng học phí",
    trigger: "Before a payment due date with an amount still to pay (timing is a tenant setting).",
    relatedType: "enrolment",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_khoa_hoc", "ten_hoc_vien", "so_tien", "han_dong", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin thông báo học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien}:",
      "Số tiền phải đóng: {so_tien}",
      "Hạn đóng: {han_dong}",
      "Xem chi tiết học phí: {lien_ket}",
      "Nếu đã đóng học phí, vui lòng bỏ qua tin nhắn này.",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien}: số tiền phải đóng {so_tien}, hạn đóng {han_dong}. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.",
    notes: [
      SMS_NO_LINK,
      "Decision: one reminder per instalment of the payment schedule (spec 02 \"Instalments\"). `{so_tien}` is the unpaid part of THAT instalment (\"Số tiền phải đóng\"), not the enrolment's whole balance; for an enrolment without a schedule it is the balance due on `{han_dong}`. To confirm with the owner (defaults row 96).",
    ],
  },
  {
    type: "overdue_reminder",
    i18nKey: "overdueReminder",
    name: "Nhắc học phí quá hạn",
    trigger: "After a payment due date has passed with an amount still to pay (overdue rules are tenant settings).",
    relatedType: "enrolment",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_khoa_hoc", "ten_hoc_vien", "han_dong", "so_tien", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin thông báo học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} đã quá hạn đóng (hạn đóng: {han_dong}).",
      "Còn phải đóng: {so_tien}",
      "Xem chi tiết học phí: {lien_ket}",
      "Vui lòng liên hệ trung tâm để hoàn tất việc đóng học phí.",
      "Nếu đã đóng học phí, vui lòng bỏ qua tin nhắn này.",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} đã quá hạn đóng (hạn {han_dong}), còn phải đóng {so_tien}. Vui lòng liên hệ trung tâm. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.",
    notes: [
      "Factual, no penalty or blame wording (copy guidelines \"No blame, no drama\").",
      "`{so_tien}` is the unpaid part of the overdue instalment (see the payment reminder).",
    ],
  },
  {
    type: "renewal_reminder",
    i18nKey: "renewalReminder",
    name: "Nhắc gia hạn",
    trigger:
      "An enrolment reaches one of the tenant's renewal reminder days before the course's last day (messaging.renewal_reminder_days_before; #128). The amount and offer dates are computed when the message is picked up.",
    relatedType: "enrolment",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_khoa_hoc", "ten_hoc_vien", "thoi_han_khoa", "ten_khoa_hoc_tiep", "so_tien", "han_uu_dai", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} {thoi_han_khoa}.",
      "Khóa học tiếp theo: {ten_khoa_hoc_tiep}",
      "Học phí: {so_tien} (áp dụng {han_uu_dai})",
      "Xem chi tiết: {lien_ket}",
      "Để gia hạn, vui lòng liên hệ trung tâm.",
      "Nếu đã gia hạn, vui lòng bỏ qua tin nhắn này.",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Học viên {ten_hoc_vien}, khóa {ten_khoa_hoc} {thoi_han_khoa}. Khóa tiếp {ten_khoa_hoc_tiep}: học phí {so_tien} ({han_uu_dai}). Liên hệ để gia hạn.",
    notes: [
      "Wording polished by ux-content (#128). Service-like on purpose: Zalo may treat a price or an offer in a care message as advertising, so the text states the amount and the period it holds, never an invitation (\"đăng ký ngay\", \"ưu đãi hấp dẫn\"). To confirm with Zalo before the ZNS template is submitted (defaults rows 96, 340-341, 344).",
      "One text for both billing units: `{thoi_han_khoa}` reads \"còn lại N buổi\" for a course counted in sessions and \"kết thúc ngày …\" for a course sold by months, so there is no month variant of the whole text.",
      "`{so_tien}` and `{han_uu_dai}` come from the same price rules as the enrol form (`renewalOffer`), computed when the worker picks the message up, never stored in `message.params`. The text never says why a discount applies and never names another student (defaults row 340).",
      SMS_NO_LINK,
    ],
  },
  {
    type: "makeup_confirmation",
    i18nKey: "makeupConfirmation",
    name: "Xác nhận buổi học bù",
    trigger: "Staff book a make-up session for the student.",
    relatedType: "class_session",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop", "gio", "ngay", "ten_chi_nhanh", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin xác nhận buổi học bù của học viên {ten_hoc_vien}:",
      "Lớp: {ten_lop}",
      "Thời gian: {gio} ngày {ngay}",
      "Chi nhánh: {ten_chi_nhanh}",
      "Xem lịch học: {lien_ket}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Đã xếp lịch học bù cho học viên {ten_hoc_vien}: lớp {ten_lop}, {gio} ngày {ngay}, tại {ten_chi_nhanh}.",
    notes: [SMS_NO_LINK],
  },
  {
    type: "makeup_reminder",
    i18nKey: "makeupReminder",
    name: "Nhắc buổi học bù",
    trigger: "Before a booked make-up session (timing is a tenant setting).",
    relatedType: "class_session",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop", "gio", "ngay", "ten_chi_nhanh", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin nhắc lịch học bù của học viên {ten_hoc_vien}:",
      "Lớp: {ten_lop}",
      "Thời gian: {gio} ngày {ngay}",
      "Chi nhánh: {ten_chi_nhanh}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Nhắc lịch học bù của học viên {ten_hoc_vien}: lớp {ten_lop}, {gio} ngày {ngay}, tại {ten_chi_nhanh}.",
  },
  {
    type: "schedule_change",
    i18nKey: "scheduleChange",
    name: "Thay đổi lịch học",
    trigger:
      "Schedule changes one staff member made within the combining window (moved, cancelled, added, room, teacher or substitute) that concern the student (#139; one message per student and notice), or a class save that staff asked to announce (teacher, room, weekly timetable or start date, #399; its own message).",
    relatedType: "schedule_notice",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop", "gio", "ngay", "thay_doi", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin thông báo thay đổi lịch học của học viên {ten_hoc_vien}:",
      "Buổi học lớp {ten_lop} lúc {gio} ngày {ngay}: {thay_doi}.",
      "Nếu có thắc mắc, vui lòng liên hệ trung tâm.",
      "Xem lịch học: {lien_ket}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Thay đổi lịch học của học viên {ten_hoc_vien}, buổi học lớp {ten_lop} lúc {gio} ngày {ngay}: {thay_doi}. Vui lòng xem lịch học trên cổng thông tin hoặc liên hệ trung tâm.",
    notes: [
      SMS_NO_LINK,
      "One text for every kind of change (moved, cancelled, added, room, teacher or substitute): the worker fills {thay_doi} with a short phrase for the first changed session by kind, and {gio} {ngay} with that session's time (the new time; the old one for a cancelled session, which has no new time). The phrase ends with \"và N buổi khác\" when the message covers more sessions. Times are never used unconditionally for the old or the new side: a cancelled session has no new time and an added one no old time (value_missing otherwise).",
      "The room name ({phong}) and the count of further sessions ({so_thay_doi_khac}) are available to a center's own text but not used here: a room is empty for a cancelled session, and a count of 0 would read badly without conditional text.",
      "A class save (#399) uses the same text: {gio} {ngay} are the first lesson to come the change applies to, and {thay_doi} is \"đổi phòng học từ buổi này\", \"đổi giáo viên từ buổi này\", \"theo lịch học hằng tuần mới\", \"theo ngày khai giảng mới\" or, for more than one of these, \"đổi thông tin lớp từ buổi này\". {phong} is empty then: a center's own text for this message should not use it.",
      "The teacher's name is never in the message (a substitute is only \"đổi giáo viên\"); the family sees the details on the portal timetable.",
      "Wording checked by ux-content: polite, one sentence per change, glossary terms (Hủy, Dời, Buổi học thêm, Phòng học, Giáo viên). Phrases stay under the 30-character ZNS limit; with more sessions the suffix is dropped when the phrase would not fit (the first change is still named).",
    ],
  },
  {
    type: "class_change",
    i18nKey: "classChange",
    name: "Chuyển lớp",
    trigger:
      "Staff moved a student to another class of the same course (#144, #378): one message per move, about the new roster place, naming the old class, the new class and the first lesson still to come. Filed only with recorded consent and when messaging.class_change_enabled is on (defaults row 321).",
    relatedType: "class_enrolment",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop_cu", "ten_lop", "gio", "ngay", "ten_chi_nhanh", "lien_ket", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin thông báo học viên {ten_hoc_vien} đã được chuyển từ lớp {ten_lop_cu} sang lớp {ten_lop}.",
      "Buổi học đầu tiên của lớp mới: {gio} ngày {ngay}, tại {ten_chi_nhanh}.",
      "Nếu có thắc mắc, vui lòng liên hệ trung tâm.",
      "Xem lịch học: {lien_ket}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Học viên {ten_hoc_vien} đã chuyển từ lớp {ten_lop_cu} sang lớp {ten_lop}. Buổi học đầu tiên: {gio} ngày {ngay}, tại {ten_chi_nhanh}.",
    notes: [
      SMS_NO_LINK,
      "{gio} {ngay} are the first lesson still to come in the new class (app_class_change_first_session), {ten_chi_nhanh} the message's branch.",
      "The room name ({phong}) is left out on purpose: the first session may have no room (room_name is NULL), and a text may not use a parameter that can be empty.",
      "The teacher's name and any figure (tuition, balance, lesson count) are never in the message; the family sees the details on the portal timetable.",
    ],
  },
  {
    type: "consent_request",
    i18nKey: "consentRequest",
    name: "Đề nghị xác nhận đồng ý",
    trigger: "A student has no recorded consent; sent to a guardian only (CHECK in 0030, defaults row 27).",
    relatedType: "student",
    audience: "guardian",
    params: ["ten_hoc_vien", "lien_ket", "ten_trung_tam"],
    zalo: [
      "Kính gửi Quý phụ huynh,",
      "Để nhận thông báo và xem thông tin học tập của học viên {ten_hoc_vien}, Phụ huynh vui lòng xác nhận đồng ý trên cổng thông tin. Xin cảm ơn.",
      "Xác nhận đồng ý: {lien_ket}",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Để nhận thông báo và xem thông tin học tập của học viên {ten_hoc_vien}, Phụ huynh vui lòng xác nhận đồng ý trên cổng thông tin. Xin cảm ơn.",
    notes: [
      "Exempt from \"no messages without consent\" (defaults row 27). Always to a guardian, so the greeting is fixed.",
      SMS_NO_LINK + " The parent signs in to the portal with a one-time code to reach the consent step.",
      "The consent screen wording is still a placeholder pending the legal check (docs/content/portal-consent.md, defaults rows 27 and 80); this text names no scope details so it need not change with it.",
    ],
  },
  {
    type: "trial_confirmation",
    i18nKey: "trialConfirmation",
    name: "Xác nhận buổi học thử",
    trigger: "Sales, a branch manager or the owner book a lead into a real session as a trial (#154); filed only when the student has recorded messages consent.",
    relatedType: "class_session",
    audience: "guardian_or_student",
    params: ["loi_chao", "ten_hoc_vien", "ten_lop", "gio", "ngay", "ten_chi_nhanh", "ten_trung_tam"],
    zalo: [
      "{loi_chao}",
      "Trung tâm xin xác nhận lịch học thử của học viên {ten_hoc_vien}:",
      "Lớp: {ten_lop}",
      "Thời gian: {gio} ngày {ngay}",
      "Chi nhánh: {ten_chi_nhanh}",
      "Nếu cần đổi lịch, vui lòng liên hệ trung tâm.",
      CLOSING,
    ].join("\n"),
    sms: "{ten_trung_tam}: Đã đặt lịch học thử cho học viên {ten_hoc_vien}: lớp {ten_lop}, {gio} ngày {ngay}, tại {ten_chi_nhanh}. Nếu cần đổi lịch, vui lòng liên hệ trung tâm.",
    notes: [
      "No portal link: a lead's family usually has no portal account yet (defaults row 43). Wording by the architect for #154, reviewed by ux-content (#313 item 9): lịch học thử and Đã đặt lịch học thử follow the glossary's trial terms (Đặt lịch học thử), not the make-up wording xếp lịch.",
      "One per booking: a trial cancelled and booked again sends a new confirmation, also for the same session (defaults row 231, 0174).",
      "Not sent when the trial is cancelled before the worker picks it up (the place is gone: related_mismatch), nor once the session is cancelled or has started (cancelled, 0094).",
    ],
  },
  {
    type: "zalo_follow_invite",
    i18nKey: "zaloFollowInvite",
    name: "Mời theo dõi Zalo",
    trigger:
      "Once for each parent, after consent to messages was recorded for a child (the job zalo.invites, every ten minutes, only with FEATURE_ZALO_LINKING on; ADR 0029 §7). Not sent to a parent who is linked already.",
    relatedType: "student",
    audience: "guardian",
    params: ["lien_ket_zalo", "ten_trung_tam"],
    zalo: [
      "Kính gửi Quý phụ huynh,",
      "Mời Phụ huynh theo dõi Zalo OA của trung tâm và liên kết Zalo để trung tâm nhận ra tin nhắn của Phụ huynh.",
      "Liên kết chỉ dùng được một lần, trong một tuần. Vui lòng không chuyển cho người khác.",
      "Liên kết Zalo: {lien_ket_zalo}",
      CLOSING,
    ].join("\n"),
    sms: null,
    notes: [
      "Zalo only, no SMS text: someone Zalo cannot reach by phone does not need an invitation to follow on Zalo, and an SMS costs money (ADR 0029 §7). When Zalo refuses it, nothing else is sent.",
      "Names the center only, never the child or the parent.",
      "To confirm with Zalo: that an invitation to follow is approved as a customer care template, and that its button may carry an address with a part after `#` (ADR 0029 §10).",
    ],
  },
  {
    type: "weekly_owner_summary",
    i18nKey: "weeklyOwnerSummary",
    name: "Báo cáo tuần",
    trigger: "Monday morning, the previous week's figures for the center's owner (week 5).",
    relatedType: null,
    audience: "owner",
    params: ["khoang_ngay", "ten_trung_tam", "tien_da_thu", "so_tien_qua_han", "ty_le_chuyen_can", "so_hoc_vien_can_gia_han", "lien_ket"],
    zalo: [
      "{ten_trung_tam} – Báo cáo tuần {khoang_ngay}",
      "Tiền đã thu: {tien_da_thu}",
      "Học phí quá hạn: {so_tien_qua_han}",
      "Tỷ lệ chuyên cần: {ty_le_chuyen_can}",
      "Học viên cần gia hạn: {so_hoc_vien_can_gia_han}",
      "Xem tổng quan: {lien_ket}",
    ].join("\n"),
    sms: "{ten_trung_tam}: Báo cáo tuần {khoang_ngay}. Tiền đã thu {tien_da_thu}, học phí quá hạn {so_tien_qua_han}.",
    notes: [
      "DRAFT, NOT SEEDED: `weekly_owner_summary` is not in the message_type CHECK list of 0030 (ADR 0011: it goes to staff and comes with its own recipient kind in week 5). The sync skips it.",
      SMS_NO_LINK,
      "Staff wording: no form of address (copy guidelines). Figures and layout are decided by the owner summary story (week 5); `{lien_ket}` there is a staff sign-in link, not a portal link.",
    ],
  },
] as const satisfies readonly MessageTemplateSource[];

export type TemplateChannel = MessageTemplateChannel;
export const TEMPLATE_CHANNELS: readonly TemplateChannel[] = MESSAGE_TEMPLATE_CHANNELS;

/** Whether the type has built-in texts, and so settings: not a draft. */
export function isSeededType(type: MessageTemplateSource["type"]): type is MessageType {
  return (MESSAGE_TYPES as readonly string[]).includes(type);
}

/** Types sent only as a direct answer to a parent's own Zalo message: no registered Zalo template, so no id. */
export function isZaloReplyOnly(type: MessageTemplateSource["type"]): boolean {
  return type === "absence_follow_up";
}

/** Whether the type also goes by SMS. False for a Zalo-only type: no SMS text, setting screen or SMS send. */
export function hasSmsText(type: MessageTemplateSource["type"]): boolean {
  return MESSAGE_TEMPLATE_SOURCES.some((s) => s.type === type && s.sms !== null);
}
