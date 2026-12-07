// Student fields that a spreadsheet column can be mapped to in the import wizard.
//
// GUESS (no real files from the pilot center yet): the field list and the header
// synonyms below come from the spec (docs/specs/02-customers-courses-tuition.md) and
// common Vietnamese spreadsheet headings. Revisit when real samples arrive.
// Synonyms are written already normalised (see normalize.ts): no accents, lower case.

export const importFieldKeys = [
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

export function isImportFieldKey(value: unknown): value is ImportFieldKey {
  return typeof value === "string" && (importFieldKeys as readonly string[]).includes(value);
}

/**
 * Mapped fields with no place on the student record yet (#28): kept in the job's rows only,
 * and the confirm step says so. GUESS until the spec adds them to the student record.
 */
export const NOT_SAVED_FIELDS: readonly ImportFieldKey[] = ["gender", "leadSource", "notes"];
