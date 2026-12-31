/**
 * Message namespaces sent to the browser, per layout. Client components ("use client" files and
 * everything they import) read messages with `useTranslations("<namespace>...")`; the catalogue
 * (messages/vi.json) is large, so each layout wraps its subtree in `<ClientMessages area="...">`
 * (src/i18n/client-messages.tsx), which provides only the namespaces listed here for that area.
 * A nested provider adds to the ones above it (`MergeClientMessages`), so an area lists only what its
 * own subtree needs beyond its ancestors' lists ("ui" is sent once, by the root).
 * Server components use `getTranslations` with the full catalogue and are not affected.
 *
 * Keys are directories under `src/app` that have a layout using `<ClientMessages area="<key>">`
 * ("" is the root layout). A file belongs to the deepest listed directory above it.
 *
 * Kept exact by `client-namespaces.test.ts`: it fails when a client component uses a namespace
 * missing here (it would render MISSING_MESSAGE in the browser) or when an entry is unused.
 * Always pass a literal namespace to `useTranslations` in client code; the test rejects calls
 * without one. To update the lists run the test and apply the diff it prints.
 */
type Catalogue = typeof import("../../messages/vi.json");

// `satisfies`: a namespace that is not in the catalogue is a type error, and the keys stay literal.
export const CLIENT_NAMESPACES = {
  "": ["ui"],
  "admin": ["supportAdmin"],
  "design-system": ["designSystem"],
  "dev": ["devOutbox", "devZaloInbound"],
  "l": ["portalLink", "portalSignIn"],
  "login": ["login", "passwordReset", "staffInvitation"],
  "portal": ["errors", "portalAbsence", "portalConsent", "portalConsentSettings", "portalHome", "portalSignIn", "shell", "timetable"],
  "zalo": ["zaloPage"],
  "teacher": ["assessments", "attendance", "availability", "errors", "leave", "lessonReport", "makeupScheduling", "notifications", "payRates", "placementTests", "shell", "timetable", "trials"],
  "staff": ["shell"],
  "staff/absences": ["absenceReview", "errors", "portalAbsence"],
  "staff/approvals": ["errors", "manualDiscounts", "ownerApprovals"],
  "staff/classes": ["assessments", "attendance", "classes", "errors", "holidays", "lessonReport", "makeupScheduling", "nextLevel", "renewals", "roomCalendar", "sessionGuests", "trials", "waitingList"],
  "staff/commission": ["commissionStatements", "errors", "salesTargets"],
  "staff/courses": ["courses", "errors"],
  "staff/holidays": ["errors", "holidays", "sessionGuests"],
  "staff/leads": ["classes", "errors", "leads", "roomCalendar", "students", "trials"],
  "staff/leave": ["classes", "errors", "leave", "substitutes"],
  "staff/messages": ["messageApproval", "messageLog", "unmatchedMessages"],
  "staff/notifications": ["notifications"],
  "staff/payroll": ["errors", "payroll"],
  "staff/promotions": ["errors", "promotions", "vouchers"],
  "staff/renewals": ["errors", "renewals"],
  "staff/rooms": ["errors", "roomCalendar", "rooms", "timetable"],
  "staff/schedule": ["classes", "errors", "roomCalendar", "sessionGuests", "timetable", "weeklyCalendar"],
  "staff/settings": ["centerRules", "commissionRules", "dataExport", "errors", "messageSettings", "studentFields", "supportAccess", "users"],
  "staff/students": ["classes", "errors", "import", "leads", "makeupCredits", "makeupScheduling", "manualDiscounts", "pauses", "paymentSchedule", "payments", "placementTests", "recordMerge", "referrals", "refunds", "roomCalendar", "students", "transfers", "trials", "zaloLinking"],
  "staff/teachers": ["availability", "errors", "payRates", "teachers", "timetable"],
  "staff/tuition": ["errors", "followUpTasks", "tuitionLedger"],
} satisfies Record<string, readonly (keyof Catalogue)[]>;

export type ClientMessagesArea = keyof typeof CLIENT_NAMESPACES;

/** The subset of the catalogue the browser needs for `area`. */
export function pickClientMessages<T extends Record<string, unknown>>(all: T, area: string): Partial<T> {
  const namespaces = (CLIENT_NAMESPACES as Record<string, readonly string[] | undefined>)[area];
  if (!namespaces) throw new Error(`Unknown client messages area "${area}"`);
  const out: Record<string, unknown> = {};
  for (const ns of namespaces) if (ns in all) out[ns] = all[ns];
  return out as Partial<T>;
}
