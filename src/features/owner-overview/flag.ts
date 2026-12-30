import "server-only";
import { env } from "@/lib/env";

/** FEATURE_ZALO_LINKING (#137): while off, "families linked to Zalo" does not exist on the owner's overview (#514). */
export const zaloFigureEnabled = () => env().FEATURE_ZALO_LINKING === "on";
