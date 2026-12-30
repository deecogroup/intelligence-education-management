// Named parameters of the built-in message templates (issue #82). Single source: the catalog
// (catalog.ts) may only use parameters declared here, the docs in docs/content/messages/ and
// the rows of message_template_default are generated from both files.
//
// Names are snake_case because message_template(_default).parameters only accepts
// `^[a-z][a-z0-9_]{0,39}$` (0030); they are unaccented Vietnamese so the center's owner can read
// them in the template editor (week 4). Every value is formatted by the worker (#80) with the
// shared formatters (glossary "Formatting rules") before rendering.

/** How a value is formatted; drives the example checks and whether a long value may be cut. */
export type TemplateParamKind =
  | "greeting" // one of GREETINGS, chosen by recipient kind
  | "name" // a person, class, course, branch or center name as staff entered it
  | "date" // dd/MM/yyyy
  | "date_range" // dd/MM – dd/MM/yyyy
  | "time" // HH:mm, 24-hour
  | "money" // formatVnd(): 1.500.000 ₫
  | "phrase" // a short worker-built phrase (never cut)
  | "count" // whole number
  | "percent" // 92%
  | "link"; // signed portal link (ADR 0011 §5)

export type TemplateParam = {
  kind: TemplateParamKind;
  /** English, for docs and the template editor's help text. */
  description: string;
  /**
   * Longest rendered value. Lengths of every channel are checked with each parameter at this
   * length, so a template fits its channel whatever the data. Names longer than this are cut
   * with "…" by `renderTemplate`; any other kind longer than this is an error.
   */
  maxLength: number;
  /** Generated, obviously fake example (the repo is public). */
  example: string;
};

/** The greeting that opens a Zalo message, by recipient kind (copy-guidelines "Forms of address", Q10). */
export const GREETINGS = {
  guardian: "Kính gửi Quý phụ huynh,",
  student: "Chào bạn,",
} as const;

// U+00A0 between number and ₫, as Intl.NumberFormat('vi-VN', VND) and formatVnd() produce.
const NBSP = " ";

export const TEMPLATE_PARAMS = {
  loi_chao: {
    kind: "greeting",
    description:
      "Greeting by recipient kind: guardian \"Kính gửi Quý phụ huynh,\", student \"Chào bạn,\" (i18n `messageTemplates.greeting`).",
    maxLength: 25,
    example: GREETINGS.guardian,
  },
  ten_trung_tam: {
    kind: "name",
    description: "The center's name as entered in tenant settings.",
    maxLength: 30,
    example: "Trung tâm Mẫu A",
  },
  ten_hoc_vien: {
    kind: "name",
    description: "Student's full name (family, middle, given).",
    maxLength: 30,
    example: "Lê Thu Hà (Mẫu)",
  },
  ten_lop: {
    kind: "name",
    description:
      "Class name as the center entered it. Texts always put it after the word \"lớp\" (\"buổi học lớp {ten_lop}\"), so a name that itself starts with \"Lớp\" reads twice: class names should not start with it.",
    maxLength: 30,
    example: "A1-01 (Mẫu)",
  },
  ten_lop_cu: {
    kind: "name",
    description:
      "Name of the class a student moved out of (class change message; texts put it after \"từ lớp\", like {ten_lop} after \"sang lớp\").",
    maxLength: 30,
    example: "A0-02 (Mẫu)",
  },
  ten_khoa_hoc: {
    kind: "name",
    description: "Course name of the enrolment.",
    maxLength: 30,
    example: "Tiếng Anh thiếu nhi A1 (Mẫu)",
  },
  ten_chi_nhanh: {
    kind: "name",
    description: "Branch where the session takes place, as the center named it (texts say \"tại {ten_chi_nhanh}\" or \"Chi nhánh: {ten_chi_nhanh}\").",
    maxLength: 30,
    example: "Quận 1 (Mẫu)",
  },
  ngay: { kind: "date", description: "Session date.", maxLength: 10, example: "10/12/2026" },
  tu_ngay: { kind: "date", description: "First day of an absence report (the session's date for a one-session report).", maxLength: 10, example: "10/12/2026" },
  den_ngay: { kind: "date", description: "Last day of an absence report, included (same as tu_ngay for one day).", maxLength: 10, example: "11/12/2026" },
  gio: { kind: "time", description: "Session start time.", maxLength: 5, example: "18:00" },
  ngay_cu: { kind: "date", description: "Session date before the change.", maxLength: 10, example: "10/12/2026" },
  gio_cu: { kind: "time", description: "Start time before the change.", maxLength: 5, example: "18:00" },
  ngay_moi: { kind: "date", description: "Session date after the change.", maxLength: 10, example: "12/12/2026" },
  gio_moi: { kind: "time", description: "Start time after the change.", maxLength: 5, example: "17:30" },
  thay_doi: {
    kind: "phrase",
    description:
      "What happened to the first changed session of a schedule change message, as one short phrase chosen by the worker from the change kind (moved: \"đã dời từ 18:00 ngày 10/12\", cancelled: \"đã hủy\", added: \"buổi học thêm\", room: \"đổi phòng học\", teacher: \"đổi giáo viên\"); \"và N buổi khác\" is appended when the message covers more sessions. Used after the session's own time {gio} {ngay}, which is the new time (the old one for a cancelled session). A class save (#399): \"đổi phòng học từ buổi này\", \"theo lịch học hằng tuần mới\" and so on, after the first lesson it applies to.",
    maxLength: 30,
    example: "đã dời từ 18:00 ngày 10/12",
  },
  phong: {
    kind: "name",
    description:
      "Room of the first changed session after the change, as the center named it. Empty for a cancelled or added-without-room session and for a class save (#399), so a text must not use it unconditionally.",
    maxLength: 30,
    example: "Phòng 101 (Mẫu)",
  },
  so_thay_doi_khac: {
    kind: "count",
    description: "How many more sessions than the first one the schedule change message covers (0 when only one).",
    maxLength: 3,
    example: "2",
  },
  bai_tap: {
    kind: "phrase",
    description:
      "The homework of a homework reminder, chosen by the worker: the exercise titles joined with \", \" (\"Unit 3, Unit 4\"), or when they do not all fit the first titles followed by \"và N bài khác\" (\"Unit 3 và 2 bài khác\"), or only the count (\"3 bài tập\") when not even one title fits. Only the titles of the exercises due for this student that day. The text puts it after \"Gồm: \" and ends it with a full stop (\"Gồm: Unit 3, Unit 4.\"), so the count form reads \"Gồm: 3 bài tập.\"",
    maxLength: 30,
    example: "Unit 3, Unit 4",
  },
  han_nop: { kind: "date", description: "Homework due date.", maxLength: 10, example: "14/12/2026" },
  han_dong: { kind: "date", description: "Payment due date of the instalment or enrolment.", maxLength: 10, example: "15/12/2026" },
  so_tien: {
    kind: "money",
    description:
      "Unpaid part of the instalment the reminder is about (amount of the instalment minus payments applied to it), or the enrolment's balance when it has no payment schedule. Never the total of several instalments. Full amount, never compact. Labelled \"Số tiền phải đóng\" before the due date and \"Còn phải đóng\" when overdue.",
    maxLength: 20,
    example: `1.500.000${NBSP}₫`,
  },
  so_buoi: { kind: "count", description: "Sessions left in the enrolment.", maxLength: 3, example: "3" },
  lien_ket: {
    kind: "link",
    description:
      "Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS.",
    maxLength: 200,
    example: "https://mau-a.example.com/l/Xy7mau",
  },
  lien_ket_zalo: {
    kind: "link",
    description:
      "Address of the center's page that links a parent's Zalo (ADR 0029 §2): https:// + tenant subdomain + root domain + /zalo# + a one-time code, made by the worker right before sending. The stored text keeps /zalo#***. Becomes the button URL of the Zalo template.",
    maxLength: 200,
    example: "https://mau-a.example.com/zalo#LK-DEMA-DEMA-DEMA",
  },
  ten_khoa_hoc_tiep: {
    kind: "name",
    description:
      "Course offered for the renewal: the renewal's next course, else the current course (renewal reminder; texts put it after \"Khóa học tiếp theo:\").",
    maxLength: 30,
    example: "Tiếng Anh thiếu nhi A2 (Mẫu)",
  },
  thoi_han_khoa: {
    kind: "phrase",
    description:
      "Where the current course stands, one phrase chosen by the worker (renewal reminder): \"còn lại 3 buổi\" for a course counted in sessions, \"kết thúc ngày dd/MM/yyyy\" for a course sold by months (no sessions to count). Used right after the course and student names.",
    maxLength: 30,
    example: "còn lại 3 buổi",
  },
  han_uu_dai: {
    kind: "phrase",
    description:
      "The period the renewal amount {so_tien} holds, one phrase chosen by the worker, read after \"áp dụng\" in the texts (renewal reminder): \"đến hết ngày dd/MM/yyyy\" with an early-renewal offer open, \"từ dd/MM đến dd/MM/yyyy\" before its window opens, \"theo bảng học phí hiện hành\" without one. Never the reason for a discount and never another student's name (defaults row 340).",
    maxLength: 30,
    example: "đến hết ngày 10/01/2027",
  },
  thong_tin_thieu: {
    kind: "phrase",
    description:
      "What an absence message does not say yet, put together by the job (question about an absence): \"học viên\", \"ngày vắng\" and \"lý do\", in that order (\"ngày vắng và lý do\"). Read after \"cần biết thêm:\".",
    maxLength: 30,
    example: "ngày vắng và lý do",
  },
  khoang_ngay: { kind: "date_range", description: "The week, Monday to Sunday.", maxLength: 18, example: "07/12 – 13/12/2026" },
  tien_da_thu: { kind: "money", description: "Cash collected in the week (Tiền đã thu).", maxLength: 20, example: `42.500.000${NBSP}₫` },
  so_tien_qua_han: { kind: "money", description: "Tuition overdue at the end of the week.", maxLength: 20, example: `3.000.000${NBSP}₫` },
  ty_le_chuyen_can: { kind: "percent", description: "Attendance rate of the week (Tỷ lệ chuyên cần).", maxLength: 4, example: "92%" },
  so_hoc_vien_can_gia_han: { kind: "count", description: "Students due for renewal under the tenant's renewal reminder rule.", maxLength: 4, example: "7" },
} as const satisfies Record<string, TemplateParam>;

export type TemplateParamName = keyof typeof TEMPLATE_PARAMS;

export function isTemplateParamName(name: string): name is TemplateParamName {
  return Object.prototype.hasOwnProperty.call(TEMPLATE_PARAMS, name);
}
