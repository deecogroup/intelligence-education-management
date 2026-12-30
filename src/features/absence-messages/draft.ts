// `absence_conversation.extracted`, shared by the message job and the review queue. Pure.
import { z } from "zod";
import { REASON_CHOICES } from "@/features/portal-absence/schema";
import { ABSENCE_FIELDS } from "@/lib/ai/absence/types";
import type { AbsenceDraft } from "./types";

/** Read with suspicion: only well-formed fields count. */
const storedDraft = z.object({
  fromDate: z.iso.date().optional().catch(undefined),
  toDate: z.iso.date().optional().catch(undefined),
  reason: z.enum(REASON_CHOICES).optional().catch(undefined),
  asked: z.array(z.enum(ABSENCE_FIELDS)).optional().catch(undefined),
});

export const readStored = (value: unknown): AbsenceDraft => storedDraft.catch({}).parse(value);
