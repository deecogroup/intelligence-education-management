// Normalises spreadsheet header names so that "Họ và tên", "HO VA TEN" and "ho va ten"
// compare equal. Vietnamese accents are removed and "đ" becomes "d".
export function normalizeHeader(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
