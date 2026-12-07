// Vietnamese-style names for fake people. Combinations are random, so any match with a real
// person is a coincidence; fake data is marked as fake where it is shown (see seed data).
import type { Rng } from "./random";

// Family names with rough relative frequency.
const FAMILY: readonly (readonly [string, number])[] = [
  ["Nguyễn", 38], ["Trần", 11], ["Lê", 9], ["Phạm", 7], ["Hoàng", 5], ["Huỳnh", 4], ["Phan", 4],
  ["Vũ", 3], ["Võ", 3], ["Đặng", 2], ["Bùi", 2], ["Đỗ", 2], ["Hồ", 2], ["Ngô", 2], ["Dương", 1],
  ["Lý", 1], ["Trương", 1], ["Đinh", 1], ["Lâm", 1], ["Mai", 1], ["Tạ", 1], ["Châu", 1],
];

const MIDDLE = {
  male: ["Văn", "Đức", "Minh", "Quốc", "Hữu", "Thành", "Gia", "Hoàng", "Anh", "Bảo", "Đăng", "Nhật"],
  female: ["Thị", "Ngọc", "Thu", "Thanh", "Minh", "Khánh", "Bảo", "Phương", "Hoài", "Mỹ", "Gia", "Tường"],
} as const;

const GIVEN = {
  male: [
    "An", "Bảo", "Bình", "Cường", "Dũng", "Duy", "Đạt", "Hải", "Hiếu", "Hoàng", "Huy", "Hùng",
    "Khang", "Khánh", "Khoa", "Kiên", "Long", "Lộc", "Minh", "Nam", "Nghĩa", "Phát", "Phong",
    "Phúc", "Quân", "Quang", "Sơn", "Tài", "Thắng", "Thiện", "Thịnh", "Toàn", "Trí", "Trung",
    "Tuấn", "Tùng", "Việt", "Vinh", "Vũ",
  ],
  female: [
    "An", "Anh", "Châu", "Chi", "Diệp", "Dung", "Giang", "Hà", "Hân", "Hằng", "Hiền", "Hoa",
    "Hương", "Lan", "Linh", "Ly", "Mai", "My", "Nga", "Ngân", "Nhi", "Nhung", "Oanh", "Phương",
    "Quỳnh", "Tâm", "Thảo", "Thư", "Thùy", "Trang", "Trâm", "Uyên", "Vân", "Vy", "Xuân", "Yến",
  ],
} as const;

export type Gender = "male" | "female";

export type FakeName = { family: string; middle: string; given: string; fullName: string; gender: Gender };

export function fakeName(rng: Rng, gender: Gender = rng.chance(0.5) ? "male" : "female", family?: string): FakeName {
  const f = family ?? rng.weighted(FAMILY);
  const middle = rng.pick(MIDDLE[gender]);
  let given = rng.pick(GIVEN[gender]);
  // "Minh Minh", "Bảo Bảo": pick again once.
  if (given === middle) given = rng.pick(GIVEN[gender]);
  return { family: f, middle, given, fullName: `${f} ${middle} ${given}`, gender };
}

/** Removes Vietnamese accents: "Đặng Thị Hằng" → "Dang Thi Hang". */
export function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
}
