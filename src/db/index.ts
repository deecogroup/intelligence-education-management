// Public database API for application code.
export { withTenant, withTenantSnapshot, withTenantSnapshotWrite, withSystemActor, TenantNotActiveError } from "./tenant";
export { resolveTenantByChannelAccount, resolveTenantBySubdomain, type ResolvedTenant } from "./resolve-tenant";
export {
  ACTOR_TYPES,
  actorTypeOf,
  anonymousContext,
  requestContextSchema,
  type ActorType,
  type AnonymousContext,
  type PlatformContext,
  type RequestContext,
  type SystemContext,
  type UserContext,
} from "./context";
export type { Db, Tx } from "./client";
export * from "./schema";
export { failedMessageCount, pingDatabase, queueSnapshot, workerHeartbeatAgeSeconds, type QueueSnapshot } from "./ops";
