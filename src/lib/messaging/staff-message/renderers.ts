// Email renderers of staff message types that carry figures instead of a link (issue #162, ADR 0023 §5). Registered per type
// next to the link minters (minters.ts); a type has a minter or a renderer, not both. The worker calls the renderer in the
// transaction that sets `sending` (system actor of the tenant, the staff message row locked) and sends the result outside
// it. A renderer answers `null` when the message is no longer wanted: the row then becomes `cancelled`. Nothing it returns
// is stored or logged.
import type { StaffMessageType, Tx } from "@/db";
import type { RenderedEmail } from "@/lib/messaging/email/template";

export type StaffEmailRenderer = (
  m: { id: string; tenantId: string; centerName: string; periodStart: string | null },
  tx: Tx,
) => Promise<RenderedEmail | null>;

export type StaffEmailRenderers = Partial<Record<StaffMessageType, StaffEmailRenderer>>;

const renderers: StaffEmailRenderers = {};

/** Registers the renderer of a type; a second registration for the same type is a bug and throws. */
export function registerStaffEmailRenderer(type: StaffMessageType, renderer: StaffEmailRenderer): void {
  if (renderers[type]) throw new Error(`an email renderer is already registered for ${type}`);
  renderers[type] = renderer;
}

/** The renderer registered for `type`, or undefined. `registry` is for tests. */
export function staffEmailRendererFor(type: StaffMessageType, registry: StaffEmailRenderers = renderers): StaffEmailRenderer | undefined {
  return registry[type];
}

/** Tests only. */
export function clearStaffEmailRenderers(): void {
  for (const k of Object.keys(renderers)) delete renderers[k as StaffMessageType];
}
