// Route templates for metric labels (issue #183, ADR 0016 §5). A request path is attacker
// controlled and is seen before authentication, so it is never used as a label: it is matched
// against this fixed list and anything else becomes "other". A test walks src/app/api and fails
// when a route that uses handleStaffRoute is missing here.
export const STAFF_ROUTE_PATTERNS = [
  "/api/tuition/ledger/export",
  "/api/commission/statements/export",
  "/api/commission/statements/[statementId]/export",
  "/api/receipts/[receiptId]/pdf",
  "/api/data-exports/[exportId]/download",
  "/api/import/files",
  "/api/import/jobs/[jobId]/undo",
  "/api/import/jobs/[jobId]/commit",
  "/api/import/jobs/[jobId]/rows",
  "/api/import/jobs/[jobId]/rows/[rowNumber]",
  "/api/import/jobs/[jobId]/mapping",
  "/api/import/jobs/[jobId]/result",
  "/api/import/jobs/[jobId]/check",
  "/api/import/jobs/[jobId]/error-file",
  "/api/payroll/periods/[periodId]/export",
  "/api/payroll/periods/[periodId]/teachers/[teacherId]/pdf",
  "/api/reports/pay-commission/export",
  "/api/reports/earned-outstanding/export",
  "/api/reports/cash-collected/export",
  "/api/reports/promotions/export",
  "/api/reports/students/export",
  "/api/overview/compare/export",
  "/api/lesson-reports/[sessionId]/summary",
] as const;

const MATCHERS = STAFF_ROUTE_PATTERNS.map((pattern) => ({
  pattern,
  re: new RegExp(`^${pattern.replace(/\[[^\]]+\]/g, "[^/]+")}/?$`),
}));

/** The route template for a path, or "other". Output is always one of a fixed set of strings. */
export function routePattern(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0] ?? "";
  return MATCHERS.find((m) => m.re.test(path))?.pattern ?? "other";
}
