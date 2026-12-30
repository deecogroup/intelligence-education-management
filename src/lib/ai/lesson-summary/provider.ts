// The only place an AI provider of lesson summaries is chosen (ADR 0031 §1). AI_PROVIDER is shared with the absence
// messages. No real provider exists: adding one means a class next to the fake, its name in AI_PROVIDER and an answer to
// defaults row 63. No "server-only".
import type { Env } from "@/lib/env";
import { createFakeLessonSummaryAi } from "./fake";
import type { LessonSummaryProvider } from "./types";

/** null: no provider (production today). The fake is never built in production, whatever it was told. */
export function createLessonSummaryAi(config: Pick<Env, "AI_PROVIDER" | "DEPLOY_ENV">): LessonSummaryProvider | null {
  if (config.AI_PROVIDER !== "fake" || config.DEPLOY_ENV === "production") return null;
  return createFakeLessonSummaryAi();
}
