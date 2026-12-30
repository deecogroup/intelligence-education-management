// The only place an AI provider of absence messages is chosen (ADR 0030 §1). No real provider exists: adding one
// means a class next to the fake, its name in AI_PROVIDER and an answer to defaults row 63. No "server-only".
import type { Env } from "@/lib/env";
import { createFakeAbsenceAi } from "./fake";
import type { AbsenceAiProvider } from "./types";

/** null: no provider (production today). The fake is never built in production, whatever it was told. */
export function createAbsenceAi(config: Pick<Env, "AI_PROVIDER" | "DEPLOY_ENV">): AbsenceAiProvider | null {
  if (config.AI_PROVIDER !== "fake" || config.DEPLOY_ENV === "production") return null;
  return createFakeAbsenceAi();
}
