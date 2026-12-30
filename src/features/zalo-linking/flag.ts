import { env } from "@/lib/env";

/** FEATURE_ZALO_LINKING (#137, ADR 0029 §9). Every screen, action and the page /zalo check it. */
export const zaloLinkingEnabled = () => env().FEATURE_ZALO_LINKING === "on";
