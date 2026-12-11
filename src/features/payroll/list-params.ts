// Payroll periods list: the optional `?month=YYYY-MM` filter (issue #331, docs/specs/reports.md section 3).
// Pure: no I/O. Lenient like the other list filters: anything that is not a real month is ignored (the full list).
// A period belongs to the month of its first day, the same rule as the pay report (migration 0099).
type Raw = string | string[] | undefined;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** `YYYY-MM` or null. The first value wins when the parameter is repeated. */
export function parsePayrollMonth(raw: Raw): string | null {
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "";
  const m = MONTH.exec(value);
  // Year 0000 is no calendar year; the database date type would refuse it.
  return m && Number(m[1]) >= 1 ? value : null;
}

/** First day of the month and of the next one, both `YYYY-MM-DD`: the half-open range of period start dates. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${String(y + 1).padStart(4, "0")}-01` : `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}`;
  return { from: `${month}-01`, to: `${next}-01` };
}

/** Query string of the payroll list for a month (`""` for none). */
export function payrollMonthQuery(month: string | null): string {
  return month ? `?month=${month}` : "";
}
