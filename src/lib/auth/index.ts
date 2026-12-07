// Staff sign-in and sessions (issue #5, docs/decisions/0004-auth.md). Server only.
// Changes here need reviewer sign-off and must keep the auth tests passing.
import "server-only";
export { getSession, requireStaff, requireStaffRoute, UnauthenticatedError } from "./current";
export { isSameOriginRequest } from "./origin";
export type { StaffContext, StaffSession } from "./session";
export { deleteUserSessions } from "./session";
export { deleteExpiredSessionsAndAttempts } from "./sign-in";
