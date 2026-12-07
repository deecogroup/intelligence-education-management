// Messy, fake student spreadsheets for import tests. Each fixture comes with the clean
// records it should import to, so tests can check parsing and clean-up row by row.
// Regenerate with `pnpm seed:fixtures` (writes tests/fixtures/import/).
import { fakeStudents, type FakeStudent } from "./people";
import { formatPhone, PHONE_STYLES } from "./phone";
import { createRng, DEFAULT_SEED, deriveSeed, type Rng } from "./random";
import { stripAccents } from "./names";
import { excelSerial, writeXlsx, type XlsxCell, type XlsxSheet } from "./xlsx";

export { DEFAULT_SEED };

export type ExpectedRow = {
  /** 1-based row number in the first sheet. */
  sheetRow: number;
  student: FakeStudent;
  /** sheetRow of the first row for the same student, when this row repeats one. */
  duplicateOf: number | null;
  /** What is deliberately odd about this row. */
  quirks: string[];
};

export type ImportFixture = {
  fileName: string;
  description: string;
  /** 1-based rows holding column headings (two rows when headings are merged). */
  headerRows: number[];
  sheets: XlsxSheet[];
  expected: ExpectedRow[];
};

const FAKE_BANNER = "DỮ LIỆU MẪU – KHÔNG CÓ THẬT";
/** A last sheet that marks the file as fake for anyone who opens it. */
const bannerSheet = (): XlsxSheet => ({
  name: "Ghi chú",
  rows: [[FAKE_BANNER], ["Tệp được tạo tự động cho kiểm thử. Tên, số điện thoại và số tiền đều là giả."]],
});
const gender = (s: FakeStudent) => (s.gender === "male" ? "Nam" : "Nữ");
const parts = (isoDate: string) => isoDate.split("-").map(Number) as [number, number, number];
const serial = (isoDate: string) => ({ date: excelSerial(...parts(isoDate)) });

/** 1. Title rows, two-level merged headings, a merged STT column and a total row. */
function mergedHeaders(rng: Rng): ImportFixture {
  const students = fakeStudents(rng, 24, 0);
  const rows: XlsxCell[][] = [
    [`DANH SÁCH HỌC VIÊN – ${FAKE_BANNER}`],
    ["Cơ sở: CS1 + CS2 · Cập nhật: 01/12/2026"],
    [],
    ["STT", "Thông tin học viên", null, null, null, "Phụ huynh", null, null, "Học tập", null, null],
    [null, "Họ và tên", "Ngày sinh", "Giới tính", "Trường", "Họ tên phụ huynh", "Quan hệ", "Số điện thoại", "Lớp", "Cơ sở", "Ngày nhập học"],
  ];
  const expected: ExpectedRow[] = [];
  students.forEach((s, i) => {
    rows.push([i + 1, s.fullName, serial(s.dateOfBirth), gender(s), s.school, s.parentName, s.parentRelation, s.parentPhone, s.className, s.branchCode, serial(s.enrolledOn)]);
    expected.push({ sheetRow: rows.length, student: s, duplicateOf: null, quirks: [] });
  });
  rows.push([]);
  rows.push([null, `Tổng cộng: ${students.length} học viên`]);
  return {
    fileName: "hoc-vien-tieu-de-gop.xlsx",
    description: "Title and update rows above the table, headings in two rows with merged group cells (Thông tin học viên, Phụ huynh, Học tập), STT merged down two rows, a blank row and a total row after the data. Dates are real Excel dates.",
    headerRows: [4, 5],
    sheets: [
      {
        name: "Danh sách",
        rows,
        merges: ["A1:K1", "A2:K2", "A4:A5", "B4:E4", "F4:H4", "I4:K4"],
        widths: [5, 24, 12, 9, 26, 24, 9, 15, 14, 7, 14],
      },
    ],
    expected,
  };
}

type DateStyle = { name: string; write: (isoDate: string) => XlsxCell };
const DATE_STYLES: DateStyle[] = [
  { name: "excel-date", write: serial },
  { name: "dd/mm/yyyy", write: (d) => { const [y, m, day] = parts(d); return `${String(day).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`; } },
  { name: "d/m/yyyy", write: (d) => { const [y, m, day] = parts(d); return `${day}/${m}/${y}`; } },
  { name: "dd-mm-yyyy", write: (d) => { const [y, m, day] = parts(d); return `${String(day).padStart(2, "0")}-${String(m).padStart(2, "0")}-${y}`; } },
  { name: "dd.mm.yy", write: (d) => { const [y, m, day] = parts(d); return `${String(day).padStart(2, "0")}.${String(m).padStart(2, "0")}.${String(y % 100).padStart(2, "0")}`; } },
  { name: "yyyy-mm-dd", write: (d) => d },
  { name: "excel-serial-as-number", write: (d) => excelSerial(...parts(d)) },
];
// Written month first (US Excel). Only used when the day is over 12, so it is never ambiguous.
const US_DATE: DateStyle = { name: "mm/dd/yyyy", write: (d) => { const [y, m, day] = parts(d); return `${m}/${day}/${y}`; } };

function messyName(rng: Rng, name: string): { value: string; quirk: string | null } {
  switch (rng.int(0, 7)) {
    case 0: return { value: name.toUpperCase(), quirk: "name-uppercase" };
    case 1: return { value: `  ${name.replace(/ /g, "  ")} `, quirk: "name-extra-spaces" };
    case 2: return { value: stripAccents(name), quirk: "name-no-accents" };
    case 3: return { value: name.toLowerCase(), quirk: "name-lowercase" };
    default: return { value: name, quirk: null };
  }
}

const GENDER_VARIANTS = { male: ["Nam", "nam", "NAM", "M", "Trai"], female: ["Nữ", "nữ", "Nu", "F", "Gái"] } as const;

const group = (v: number, sep: string) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, sep);

const formatVnd = (rng: Rng, v: number): { value: XlsxCell; quirk: string } => {
  switch (rng.int(0, 3)) {
    case 0: return { value: v, quirk: "money-number" };
    case 1: return { value: group(v, "."), quirk: "money-dot-thousands" }; // 3.500.000
    case 2: return { value: `${group(v, ",")}đ`, quirk: "money-comma-thousands-dong" };
    default: {
      const tr = v / 1_000_000;
      return { value: `${String(tr).replace(".", ",")}tr`, quirk: "money-trieu-shorthand" }; // 3,5tr
    }
  }
};

/** 2. One heading row, but every date, phone, name, gender and money cell written differently. */
function mixedFormats(rng: Rng): ImportFixture {
  const students = fakeStudents(rng, 30, 1000);
  const rows: XlsxCell[][] = [
    ["Họ tên HV", "Ngày sinh", "GT", "SĐT phụ huynh", "Tên PH", "Lớp", "Ngày ĐK", "Đã đóng (VNĐ)", "Ghi chú"],
  ];
  const expected: ExpectedRow[] = [];
  students.forEach((s, i) => {
    const quirks: string[] = [];
    const name = messyName(rng, s.fullName);
    if (name.quirk) quirks.push(name.quirk);
    const day = parts(s.dateOfBirth)[2];
    const dobStyle = day > 12 && rng.chance(0.15) ? US_DATE : DATE_STYLES[i % DATE_STYLES.length];
    quirks.push(`dob-${dobStyle.name}`);
    const enrolStyle = rng.pick(DATE_STYLES);
    quirks.push(`enrolled-${enrolStyle.name}`);
    const phoneStyle = PHONE_STYLES[i % PHONE_STYLES.length];
    quirks.push(`phone-${phoneStyle}`);
    const phone = phoneStyle === "noZero" ? Number(formatPhone(s.parentPhone, phoneStyle)) : formatPhone(s.parentPhone, phoneStyle);
    const g = rng.pick(GENDER_VARIANTS[s.gender]);
    const money = formatVnd(rng, s.paidVnd);
    quirks.push(money.quirk);
    const blankGender = rng.chance(0.1);
    if (blankGender) quirks.push("gender-missing");
    rows.push([
      name.value,
      dobStyle.write(s.dateOfBirth),
      blankGender ? null : g,
      phone,
      s.parentName,
      s.className,
      enrolStyle.write(s.enrolledOn),
      money.value,
      rng.chance(0.2) ? rng.pick(["Học thử 2 buổi", "Chuyển từ lớp khác", "Hay nghỉ thứ 7", "Anh/chị em học cùng"]) : null,
    ]);
    expected.push({ sheetRow: rows.length, student: s, duplicateOf: null, quirks });
  });
  return {
    fileName: "hoc-vien-dinh-dang-lon-xon.xlsx",
    description: "Short headings, then mixed formats in every row: Excel dates, dd/mm/yyyy, d/m/yyyy, dd-mm-yyyy, dd.mm.yy, yyyy-mm-dd, bare serial numbers and a few US mm/dd/yyyy dates (day over 12 only); phones with spaces, dots, dashes, +84 or a lost leading zero; names in upper/lower case, extra spaces or without accents; gender as Nam/M/Trai/Nữ/F/Gái or blank; money as a number, 3.500.000, 3,500,000đ or 3,5tr.",
    headerRows: [1],
    sheets: [{ name: "Học viên", rows, widths: [26, 12, 6, 16, 24, 14, 12, 14, 22] }, bannerSheet()],
    expected,
  };
}

/** 3. Duplicates: exact copies, near copies, and siblings who share a parent (not duplicates). */
function duplicates(rng: Rng): ImportFixture {
  const students = fakeStudents(rng, 20, 2000);
  const header = ["Họ và tên", "Ngày sinh", "Số điện thoại phụ huynh", "Họ tên phụ huynh", "Lớp", "Cơ sở"];
  const line = (s: FakeStudent, name = s.fullName, phone = s.parentPhone): XlsxCell[] => {
    const [y, m, d] = parts(s.dateOfBirth);
    return [name, `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`, phone, s.parentName, s.className, s.branchCode];
  };
  type Entry = { student: FakeStudent; cells: XlsxCell[]; dupOfIndex: number | null; quirks: string[] };
  const entries: Entry[] = students.map((s) => ({ student: s, cells: line(s), dupOfIndex: null, quirks: [] }));
  // Pick distinct originals for each kind of repeat.
  const picks = rng.shuffle(students.map((_, i) => i)).slice(0, 6);
  const repeats: Entry[] = [
    { student: students[picks[0]], cells: line(students[picks[0]]), dupOfIndex: picks[0], quirks: ["duplicate-exact"] },
    { student: students[picks[1]], cells: line(students[picks[1]]), dupOfIndex: picks[1], quirks: ["duplicate-exact"] },
    { student: students[picks[2]], cells: line(students[picks[2]], students[picks[2]].fullName.toUpperCase()), dupOfIndex: picks[2], quirks: ["duplicate-name-case"] },
    { student: students[picks[3]], cells: line(students[picks[3]], stripAccents(students[picks[3]].fullName)), dupOfIndex: picks[3], quirks: ["duplicate-name-no-accents"] },
    { student: students[picks[4]], cells: line(students[picks[4]], undefined, formatPhone(students[picks[4]].parentPhone, "intlSpaced")), dupOfIndex: picks[4], quirks: ["duplicate-phone-format"] },
    { student: students[picks[5]], cells: line(students[picks[5]], ` ${students[picks[5]].fullName.replace(/ /g, "  ")}  `, formatPhone(students[picks[5]].parentPhone, "dotted")), dupOfIndex: picks[5], quirks: ["duplicate-spaces-and-phone-format"] },
  ];
  // Insert repeats after their original, spread through the sheet.
  const ordered: Entry[] = [];
  entries.forEach((e, i) => {
    ordered.push(e);
    for (const r of repeats) if (r.dupOfIndex === i && rng.chance(0.5)) ordered.push(r);
  });
  for (const r of repeats) if (!ordered.includes(r)) ordered.push(r);

  const rows: XlsxCell[][] = [header];
  const rowOfStudentIndex = new Map<number, number>();
  const expected: ExpectedRow[] = [];
  // Siblings: same parent phone, different child, never a duplicate.
  const phoneCount = new Map<string, number>();
  for (const s of students) phoneCount.set(s.parentPhone, (phoneCount.get(s.parentPhone) ?? 0) + 1);
  for (const e of ordered) {
    rows.push(e.cells);
    const sheetRow = rows.length;
    const idx = students.indexOf(e.student);
    if (e.dupOfIndex === null) rowOfStudentIndex.set(idx, sheetRow);
    const quirks = [...e.quirks];
    if (e.dupOfIndex === null && (phoneCount.get(e.student.parentPhone) ?? 0) > 1) quirks.push("sibling-shares-parent-phone");
    expected.push({ sheetRow, student: e.student, duplicateOf: e.dupOfIndex === null ? null : rowOfStudentIndex.get(e.dupOfIndex)!, quirks });
  }
  const left = fakeStudents(rng, 4, 2500);
  return {
    fileName: "hoc-vien-trung-lap.xlsx",
    description: "Students with repeats: two exact copies, and four near copies (name in capitals, name without accents, phone written +84 …, extra spaces with a dotted phone). Siblings share a parent phone and are not duplicates. A second sheet lists students who have left and is not part of the import.",
    headerRows: [1],
    sheets: [
      { name: "Đang học", rows, widths: [26, 12, 18, 24, 14, 7] },
      { name: "Đã nghỉ", rows: [header, ...left.map((s) => line(s))] },
      bannerSheet(),
    ],
    expected,
  };
}

export function buildImportFixtures(seed = DEFAULT_SEED): ImportFixture[] {
  const rng = (label: string) => createRng(deriveSeed(seed, label));
  return [mergedHeaders(rng("merged-headers")), mixedFormats(rng("mixed-formats")), duplicates(rng("duplicates"))];
}

export function fixtureFiles(seed = DEFAULT_SEED): { name: string; bytes: Uint8Array }[] {
  const enc = new TextEncoder();
  return buildImportFixtures(seed).flatMap((f) => [
    { name: f.fileName, bytes: writeXlsx(f.sheets) },
    {
      name: f.fileName.replace(/\.xlsx$/, ".expected.json"),
      bytes: enc.encode(
        JSON.stringify({ note: `${FAKE_BANNER}. Generated by pnpm seed:fixtures (seed ${seed}); do not edit by hand.`, description: f.description, headerRows: f.headerRows, rows: f.expected }, null, 2) + "\n",
      ),
    },
  ]);
}
