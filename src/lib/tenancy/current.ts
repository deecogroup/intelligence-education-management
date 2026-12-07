import "server-only";
import { headers } from "next/headers";
import { cache } from "react";
import type { ResolvedTenant } from "@/db";
import { resolveSite, type Site } from "./site";

/**
 * The Site for the current request, resolved from its Host header. Memoised for one request
 * with React cache(); never stored across requests ('use cache' must not wrap this).
 * Reading headers() makes the caller dynamic, so render it inside a <Suspense> boundary.
 */
export const getCurrentSite = cache(async (): Promise<Site> => {
  const host = (await headers()).get("host");
  return resolveSite(host);
});

/**
 * The active center for this request, or null (root domain; proxy.ts has already answered
 * unknown and suspended hosts). Public branding only: name, logo, primary color.
 */
export async function getCurrentTenant(): Promise<ResolvedTenant | null> {
  const site = await getCurrentSite();
  return site.kind === "tenant" ? site.tenant : null;
}
