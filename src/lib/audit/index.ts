// Audit log (issue #12). Server only: the writer runs inside withTenant.
import "server-only";

export * from "./actions";
export {
  sanitizeAuditMetadata,
  containsPersonalData,
  isForbiddenMetadataKey,
  isForbiddenMetadataString,
  type AuditMetadata,
} from "./sanitize";
export { AUDIT_METADATA_SCHEMAS, validateAuditMetadata } from "./metadata";
export { audit, writeAudit, writeAuditMany, type AuditActor, type AuditEntry, type AuditRequest } from "./write";
export {
  auditPermissionDenied,
  auditRequestFromHeaders,
  auditSignIn,
  auditSignInFailed,
  auditSignOut,
} from "./events";
export { beginPageView } from "./page-view";
export { findAuditEntries, type FoundAuditEntry } from "./find";
export { auditPageView, type PageViewRequest } from "./view";
