// Fake students with their parent, for fixtures and (later) seeded tables.
import { fakePhone } from "./phone";
import { fakeName, type Gender } from "./names";
import type { Rng } from "./random";

export type FakeStudent = {
  fullName: string;
  gender: Gender;
  /** ISO date, yyyy-mm-dd. */
  dateOfBirth: string;
  school: string;
  parentName: string;
  parentRelation: "Bố" | "Mẹ" | "Ông" | "Bà";
  /** Canonical fake number, 10 digits starting 0100. */
  parentPhone: string;
  className: string;
  branchCode: "CS1" | "CS2";
  /** ISO date, yyyy-mm-dd. */
  enrolledOn: string;
  /** Whole VND, a made-up amount (not any center's prices). */
  paidVnd: number;
};

// Generic made-up school and class names (no real school is named).
const SCHOOLS = [
  "Trường Tiểu học Mẫu số 1", "Trường Tiểu học Mẫu số 2", "Trường Tiểu học Mẫu số 5",
  "Trường THCS Mẫu số 3", "Trường THCS Mẫu số 7", "Trường THPT Mẫu số 4",
];
const CLASSES = ["Mầm non A1", "Thiếu nhi 1A", "Thiếu nhi 2B", "Thiếu niên 3A", "Giao tiếp B1", "Luyện thi 5.0", "Luyện thi 6.5"];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/**
 * Generates students. Some share a parent (siblings), which is not a duplicate. Phone
 * numbers are handed out from `phoneStart` upwards so separate files never collide.
 */
export function fakeStudents(rng: Rng, count: number, phoneStart = 0): FakeStudent[] {
  const out: FakeStudent[] = [];
  let phoneIndex = phoneStart;
  while (out.length < count) {
    const parentGender: Gender = rng.chance(0.7) ? "female" : "male";
    const parent = fakeName(rng, parentGender);
    const parentPhone = fakePhone(phoneIndex++);
    const children = out.length + 1 < count && rng.chance(0.15) ? 2 : 1;
    // Children take the father's family name: the parent's own, or, for a mother on file, often
    // another one. Siblings always share it.
    const childFamily = parentGender === "male" || rng.chance(0.3) ? parent.family : fakeName(rng, "male").family;
    for (let c = 0; c < children; c++) {
      const child = fakeName(rng, undefined, childFamily);
      const birthYear = rng.int(2010, 2021);
      const enrolYear = rng.int(2024, 2026);
      out.push({
        fullName: child.fullName,
        gender: child.gender,
        dateOfBirth: iso(birthYear, rng.int(1, 12), rng.int(1, 28)),
        school: rng.pick(SCHOOLS),
        parentName: parent.fullName,
        parentRelation: parentGender === "male" ? "Bố" : "Mẹ",
        parentPhone,
        className: rng.pick(CLASSES),
        branchCode: rng.chance(0.6) ? "CS1" : "CS2",
        enrolledOn: iso(enrolYear, rng.int(1, enrolYear === 2026 ? 11 : 12), rng.int(1, 28)),
        paidVnd: rng.int(10, 90) * 100_000,
      });
    }
  }
  return out;
}
