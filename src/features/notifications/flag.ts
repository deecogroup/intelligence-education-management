import "server-only";
// The bell and the list page share the leave flag until another feature gives notifications their own (#105).
export { leaveRequestsEnabled as notificationsEnabled } from "@/features/leave/flag";
