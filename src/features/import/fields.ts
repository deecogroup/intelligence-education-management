import type { ImportKind } from "@/db/schema";
// Student fields that a spreadsheet column can be mapped to in the import wizard.
//
// GUESS (no real files from the pilot center yet): the field list and the header
// synonyms below come from the spec (docs/specs/02-customers-courses-tuition.md) and
// common Vietnamese spreadsheet headings. Revisit when real samples arrive.
// Synonyms are written already normalised (see normalize.ts): no accents, lower case.

export const studentFieldKeys = [
  "studentCode",
  "studentFullName",
  "dateOfBirth",
  "gender",
  "studentPhone",
  "parentFullName",
  "parentPhone",
  "parentEmail",
  "school",
  "schoolGrade",
  "level",
  "learningGoal",
  "leadSource",
  "studentStatus",
  "notes",
] as const;

/** Fields only an enrolment import has (issue #30); it also uses studentCode, studentFullName and parentPhone. */
export const enrolmentOnlyFieldKeys = [
  "courseName",
  "startDate",
  "endDate",
  "sessionsPurchased",
  "agreedPrice",
  "enrolmentStatus",
] as const;

/** Fields of a syllabus import (issue #91): one row per lesson of one course. */
export const syllabusFieldKeys = [
  "lessonNumber",
  "lessonTitle",
  "lessonVocabulary",
  "lessonGrammar",
  "lessonSkills",
  "lessonMaterials",
  "lessonExercises",
] as const;

/**
 * Fields only a payment-history import has (issue #87); it also uses studentCode, studentFullName,
 * parentPhone and courseName.
 */
export const paymentOnlyFieldKeys = [
  "enrolmentStartDate",
  "paidOn",
  "amountVnd",
  "method",
  "receiptNumber",
  "note",
] as const;

/** Fields of a teacher import (issue #177): one row per teacher. */
export const teacherFieldKeys = ["teacherFullName", "teacherPhone", "teacherEmail", "teacherDisplayName", "teacherLevels", "employmentType"] as const;

/** Fields of a room import (issue #177): one row per room. */
export const roomFieldKeys = ["roomName", "roomCapacity", "equipmentNote"] as const;

/**
 * Fields only a class import has (issue #177); it also uses courseName, startDate, studentCode,
 * studentFullName, parentPhone and the teacher's name, phone and email.
 */
export const classOnlyFieldKeys = ["classCode", "className", "roomName", "scheduleText", "maxStudents", "minStudents", "sessionsHeld"] as const;

/** Every field of every import kind. */
export const importFieldKeys = [
  ...studentFieldKeys,
  ...enrolmentOnlyFieldKeys,
  ...syllabusFieldKeys,
  ...paymentOnlyFieldKeys,
  ...teacherFieldKeys,
  ...roomFieldKeys,
  ...classOnlyFieldKeys,
] as const;

export type ImportFieldKey = (typeof importFieldKeys)[number];

export type ImportField = {
  key: ImportFieldKey;
  required: boolean;
  synonyms: readonly string[];
  /** Generic headers (e.g. "SĐT") used only when no column matches a specific synonym. */
  fallbackSynonyms?: readonly string[];
};

// GUESS: student name and a parent phone are required. A parent phone is how the
// center reaches the family (Zalo) and how duplicates are matched later.
export const importFields: readonly ImportField[] = [
  { key: "studentCode", required: false, synonyms: ["ma hv", "ma hoc vien", "mshv", "ma so hoc vien", "student id", "student code"], fallbackSynonyms: ["ma"] },
  {
    key: "studentFullName",
    required: true,
    synonyms: ["ho va ten", "ho ten", "ho ten hv", "ho ten hoc vien", "ten hoc vien", "ten hv", "hoc vien", "hoc sinh", "ten hoc sinh", "ho ten hoc sinh", "ho va ten hoc vien", "full name", "student name"],
    fallbackSynonyms: ["name", "ten"],
  },
  { key: "dateOfBirth", required: false, synonyms: ["ngay sinh", "ns", "sinh ngay", "ngay thang nam sinh", "nam sinh", "dob", "date of birth", "birthday"] },
  { key: "gender", required: false, synonyms: ["gioi tinh", "gt", "nam nu", "gender"] },
  { key: "studentPhone", required: false, synonyms: ["sdt hv", "sdt hoc vien", "dien thoai hoc vien", "so dien thoai hoc vien", "sdt hs", "student phone"] },
  {
    key: "parentFullName",
    required: false,
    synonyms: ["phu huynh", "ho ten phu huynh", "ten phu huynh", "ho ten ph", "ten ph", "bo me", "ten bo me", "nguoi giam ho", "parent", "parent name"],
  },
  {
    key: "parentPhone",
    required: true,
    synonyms: ["sdt ph", "sdt phu huynh", "so dien thoai phu huynh", "dien thoai phu huynh", "sdt ph zalo", "parent phone"],
    fallbackSynonyms: ["sdt", "so dien thoai", "dien thoai", "dt", "sdt lien he", "zalo", "sdt zalo", "phone"],
  },
  { key: "parentEmail", required: false, synonyms: ["email", "email phu huynh", "email ph", "e mail", "mail"] },
  { key: "school", required: false, synonyms: ["truong", "truong hoc", "ten truong", "school"] },
  // "Lớp" alone is left out on purpose: at a language center it usually means the
  // center's own class, not the grade at school.
  { key: "schoolGrade", required: false, synonyms: ["khoi", "lop o truong", "lop truong", "khoi lop", "grade"] },
  { key: "level", required: false, synonyms: ["trinh do", "cap do", "level", "ket qua dau vao", "kq dau vao", "xep lop"] },
  { key: "learningGoal", required: false, synonyms: ["muc tieu", "muc tieu hoc", "goal"] },
  { key: "leadSource", required: false, synonyms: ["nguon", "nguon khach", "nguon khach hang", "kenh", "source"] },
  { key: "studentStatus", required: false, synonyms: ["trang thai", "tinh trang", "status"] },
  { key: "notes", required: false, synonyms: ["ghi chu", "note", "notes"] },
];

export const requiredFieldKeys: readonly ImportFieldKey[] = importFields.filter((f) => f.required).map((f) => f.key);

const byKey = new Map(importFields.map((f) => [f.key, f]));
const studentKey = (key: ImportFieldKey, required = false): ImportField => ({ ...byKey.get(key)!, required });

// Enrolment history files (issue #30, defaults row 17). GUESS (no sample files yet): one row
// per enrolment, headings below. The student is found by code, or by name + parent phone: none
// of the three is required on its own (checkMapping asks for code, or both name and phone).
// "Lớp" is left out again: it names a class, not a course.
const courseNameField: ImportField = {
  key: "courseName",
  required: true,
  synonyms: ["khoa hoc", "ten khoa hoc", "khoa hoc dang ky", "chuong trinh", "chuong trinh hoc", "goi hoc", "course", "course name"],
  fallbackSynonyms: ["khoa"],
};

export const enrolmentFields: readonly ImportField[] = [
  studentKey("studentCode"),
  studentKey("studentFullName"),
  studentKey("parentPhone"),
  courseNameField,
  {
    key: "startDate",
    required: true,
    synonyms: ["ngay bat dau", "ngay nhap hoc", "ngay vao hoc", "ngay ghi danh", "ngay dang ky", "bat dau", "tu ngay", "start date"],
  },
  { key: "endDate", required: false, synonyms: ["ngay ket thuc", "ngay hoan thanh", "ket thuc", "den ngay", "end date"] },
  {
    key: "sessionsPurchased",
    required: false,
    synonyms: ["so buoi", "so buoi mua", "so buoi dang ky", "tong so buoi", "so buoi hoc", "sessions"],
  },
  {
    key: "agreedPrice",
    required: false,
    synonyms: ["hoc phi", "hoc phi thoa thuan", "hoc phi da chot", "hoc phi thuc thu", "gia", "gia khoa hoc", "thanh tien", "so tien", "price", "fee"],
  },
  { key: "enrolmentStatus", required: false, synonyms: ["trang thai", "tinh trang", "trang thai hoc", "status"] },
];

// Syllabus files (issue #91, defaults row 49). GUESS (no sample files yet): one row per lesson,
// headings below. Only the title is required; without a lesson number the file order counts.
export const syllabusFields: readonly ImportField[] = [
  { key: "lessonNumber", required: false, synonyms: ["bai so", "so bai", "bai", "stt", "so thu tu", "buoi", "buoi so", "lesson", "lesson no", "no"] },
  {
    key: "lessonTitle",
    required: true,
    synonyms: ["ten bai", "ten bai hoc", "bai hoc", "chu de", "chu de bai hoc", "noi dung", "tieu de", "title", "topic", "unit"],
    fallbackSynonyms: ["ten"],
  },
  { key: "lessonVocabulary", required: false, synonyms: ["tu vung", "tu moi", "vocabulary", "vocab"] },
  { key: "lessonGrammar", required: false, synonyms: ["ngu phap", "cau truc", "grammar"] },
  { key: "lessonSkills", required: false, synonyms: ["ky nang", "ki nang", "skills", "skill"] },
  { key: "lessonMaterials", required: false, synonyms: ["tai lieu", "hoc lieu", "link tai lieu", "duong dan", "materials", "link"] },
  { key: "lessonExercises", required: false, synonyms: ["bai tap", "bai tap ve nha", "btvn", "homework", "exercises"] },
];

// Payment history files (issue #87, defaults row 48). GUESS (no sample files yet): one row per
// payment, headings below. The student is found as in an enrolment file (code, or name + parent
// phone); the course (and the enrolment's start date when the student has two enrolments of it)
// finds the enrolment. Receipt number and note are optional.
export const paymentFields: readonly ImportField[] = [
  studentKey("studentCode"),
  studentKey("studentFullName"),
  studentKey("parentPhone"),
  courseNameField,
  {
    key: "enrolmentStartDate",
    required: false,
    synonyms: ["ngay bat dau", "ngay nhap hoc", "ngay vao hoc", "ngay ghi danh", "ngay dang ky", "bat dau", "ngay bat dau khoa", "start date"],
  },
  {
    key: "paidOn",
    required: true,
    synonyms: ["ngay thanh toan", "ngay dong", "ngay dong tien", "ngay dong hoc phi", "ngay thu", "ngay thu tien", "ngay nop", "ngay nop tien", "payment date", "paid on", "date"],
  },
  {
    key: "amountVnd",
    required: true,
    synonyms: ["so tien", "so tien thanh toan", "so tien dong", "so tien thu", "da dong", "da thu", "thanh toan", "dong", "thu", "amount", "paid"],
  },
  {
    key: "method",
    required: false,
    synonyms: ["hinh thuc", "hinh thuc thanh toan", "phuong thuc", "phuong thuc thanh toan", "hinh thuc thu", "payment method", "method"],
  },
  {
    key: "receiptNumber",
    required: false,
    synonyms: ["so phieu thu", "phieu thu", "so bien lai", "bien lai", "ma phieu thu", "ma bien lai", "so chung tu", "receipt", "receipt number"],
  },
  { key: "note", required: false, synonyms: ["ghi chu", "noi dung", "dien giai", "note", "notes"] },
];

// Teacher files (issue #177, ADR 0022). GUESS (no sample files yet): one row per teacher. A teacher
// without phone and email is allowed with a warning (matched by name only).
export const teacherFields: readonly ImportField[] = [
  {
    key: "teacherFullName",
    required: true,
    synonyms: ["ho va ten", "ho ten", "ho ten giao vien", "ten giao vien", "giao vien", "ho va ten giao vien", "ten gv", "ho ten gv", "teacher", "teacher name", "full name"],
    fallbackSynonyms: ["name", "ten"],
  },
  {
    key: "teacherPhone",
    required: false,
    synonyms: ["sdt giao vien", "so dien thoai giao vien", "dien thoai giao vien", "sdt gv", "teacher phone"],
    fallbackSynonyms: ["sdt", "so dien thoai", "dien thoai", "dt", "zalo", "phone"],
  },
  {
    key: "teacherEmail",
    required: false,
    synonyms: ["email giao vien", "email gv", "teacher email"],
    fallbackSynonyms: ["email", "e mail", "mail"],
  },
  { key: "teacherDisplayName", required: false, synonyms: ["ten hien thi", "ten goi", "ten thuong goi", "biet danh", "display name", "nickname"] },
  { key: "teacherLevels", required: false, synonyms: ["trinh do day", "cap do day", "trinh do giang day", "cac trinh do", "levels", "teaching levels"], fallbackSynonyms: ["trinh do", "level"] },
  {
    key: "employmentType",
    required: false,
    synonyms: ["toan thoi gian ban thoi gian", "hinh thuc lam viec", "loai hop dong", "loai giao vien", "full time part time", "employment", "employment type"],
    fallbackSynonyms: ["hinh thuc", "loai"],
  },
];

// Room files (issue #177). GUESS: one row per room; name and capacity are required.
export const roomFields: readonly ImportField[] = [
  {
    key: "roomName",
    required: true,
    synonyms: ["ten phong", "phong hoc", "ten phong hoc", "so phong", "ma phong", "phong", "room", "room name"],
    fallbackSynonyms: ["ten"],
  },
  {
    key: "roomCapacity",
    required: true,
    synonyms: ["suc chua", "suc chua phong", "so cho", "so cho ngoi", "toi da", "si so toi da", "capacity", "seats"],
    fallbackSynonyms: ["si so"],
  },
  { key: "equipmentNote", required: false, synonyms: ["thiet bi", "trang thiet bi", "co so vat chat", "ghi chu thiet bi", "ghi chu", "equipment", "note", "notes"] },
];

// Class files (issue #177). GUESS: one row per class, or one row per class and student (rows of a
// class are grouped by class code). Class code, course, start date and schedule text are required.
// "Lớp" alone is left out again (it could be the school grade); "Mã lớp" and "Tên lớp" are specific.
export const classFields: readonly ImportField[] = [
  { key: "classCode", required: true, synonyms: ["ma lop", "ma lop hoc", "lop ma", "class code", "class id"] },
  { key: "className", required: false, synonyms: ["ten lop", "ten lop hoc", "lop hoc", "lop", "class", "class name"] },
  { ...courseNameField },
  {
    key: "teacherFullName",
    required: false,
    synonyms: ["giao vien", "ten giao vien", "giao vien phu trach", "giao vien chu nhiem", "gv", "gvcn", "ho ten giao vien", "teacher", "teacher name"],
  },
  { key: "teacherPhone", required: false, synonyms: ["sdt giao vien", "so dien thoai giao vien", "dien thoai giao vien", "sdt gv", "teacher phone"] },
  { key: "teacherEmail", required: false, synonyms: ["email giao vien", "email gv", "teacher email"] },
  { key: "roomName", required: false, synonyms: ["phong", "phong hoc", "ten phong", "phong hoc co dinh", "room", "room name"] },
  {
    key: "startDate",
    required: true,
    synonyms: ["ngay khai giang", "khai giang", "ngay bat dau", "ngay bat dau lop", "ngay mo lop", "bat dau", "tu ngay", "start date"],
  },
  {
    key: "scheduleText",
    required: true,
    synonyms: ["lich hoc", "lich", "thoi gian hoc", "thoi khoa bieu", "tkb", "gio hoc", "ngay hoc", "ca hoc", "schedule", "timetable"],
  },
  { key: "maxStudents", required: false, synonyms: ["si so toi da", "toi da", "si so", "so hv toi da", "max students", "capacity"] },
  { key: "minStudents", required: false, synonyms: ["si so toi thieu", "toi thieu", "so hv toi thieu", "min students"] },
  {
    key: "sessionsHeld",
    required: false,
    synonyms: ["so buoi da hoc", "da hoc", "so buoi da day", "da day", "buoi da hoc", "sessions held", "lessons held"],
  },
  studentKey("studentCode"),
  studentKey("studentFullName"),
  studentKey("parentPhone"),
];

/**
 * Kinds the upload accepts. `teachers` and `rooms` are complete (#177); `classes` exists in the database (0173, ADR 0022)
 * and join this list with their check and commit steps (#177).
 */
export const UPLOADABLE_IMPORT_KINDS = ["students", "enrolments", "syllabus", "payments", "teachers", "rooms"] as const satisfies readonly ImportKind[];

/** The fields offered for an import kind, in the order the mapping step lists them. */
export function fieldsFor(kind: ImportKind): readonly ImportField[] {
  if (kind === "teachers") return teacherFields;
  if (kind === "rooms") return roomFields;
  if (kind === "classes") return classFields;
  if (kind === "syllabus") return syllabusFields;
  if (kind === "payments") return paymentFields;
  return kind === "enrolments" ? enrolmentFields : importFields;
}

export function requiredFor(kind: ImportKind): readonly ImportFieldKey[] {
  return fieldsFor(kind).filter((f) => f.required).map((f) => f.key);
}

/** A field that an import of this kind can map a column to. */
export function isFieldOf(kind: ImportKind, value: unknown): value is ImportFieldKey {
  return typeof value === "string" && fieldsFor(kind).some((f) => f.key === value);
}

export function isImportFieldKey(value: unknown): value is ImportFieldKey {
  return typeof value === "string" && (importFieldKeys as readonly string[]).includes(value);
}

/**
 * Mapped fields with no place on the student record yet (#28): kept in the job's rows only,
 * and the confirm step says so. GUESS until the spec adds them to the student record.
 */
export const NOT_SAVED_FIELDS: readonly ImportFieldKey[] = ["gender", "leadSource", "notes"];
