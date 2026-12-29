// The center's own student fields (#172): a value as shown to a person. Pure, client-safe.
import { formatDate } from "@/lib/format/date";
import type { StudentFieldValue } from "./types";

/** "" when empty (callers show "Chưa có"). A date is `dd/mm/yyyy`; a number uses the Vietnamese decimal comma; a list is already its option's label. */
export function displayFieldValue(f: Pick<StudentFieldValue, "type" | "value">): string {
  const v = f.value;
  if (v === null || v === undefined || v === "") return "";
  if (f.type === "date") return formatDate(String(v));
  if (f.type === "number" && typeof v === "number") return new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 4 }).format(v);
  return String(v);
}
