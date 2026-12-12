import "server-only";

/**
 * The bell and the list page always show for signed-in staff: since #119 the database writes a
 * notice that has no feature flag (`tuition.overdue_escalated`, the overdue escalation), next to
 * the leave (#104) and waiting list (#145) notices, which have their own flags upstream.
 */
export function notificationsEnabled(): boolean {
  return true;
}
