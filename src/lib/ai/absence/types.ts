// The AI that reads a parent's absence message (issue #136, ADR 0030 §3): the only place text goes to an AI
// provider. No provider is chosen, so only a fake implements it. Pure: no I/O, no "server-only".
//
// What a provider may receive is exactly AbsenceAiInput: no id, phone, family name, center or class name.
import { z } from "zod";
import { REASON_CHOICES } from "@/features/portal-absence/schema";

/** Milliseconds a provider has to answer (AC5); then the message goes to staff. */
export const ABSENCE_AI_TIMEOUT_MS = 10_000;
/** Longest text sent, after redactForAi(); a longer message goes to staff unread. */
export const ABSENCE_AI_MAX_TEXT = 1000;
/** A field below this confidence counts as missing and is asked for. */
export const ABSENCE_AI_MIN_CONFIDENCE = 0.7;

export const ABSENCE_FIELDS = ["student", "dates", "reason"] as const;
export type AbsenceField = (typeof ABSENCE_FIELDS)[number];

const day = z.iso.date();

export type AbsenceAiInput = {
  /** The parent's words, phone numbers, addresses of web pages and emails removed. */
  text: string;
  /** `ref` is `c1`, `c2`…: made for this call; never a database id. `givenName` is "" when two children share it. */
  children: readonly { ref: string; givenName: string; sessionDates: readonly string[] }[];
  /** The center's day `YYYY-MM-DD`, to read "thứ 5 này". */
  today: string;
  /** What the center's last question asked, so "vì ốm" reads as an answer. Empty for a first message. */
  asked: readonly AbsenceField[];
};

const confidence = z.number().min(0).max(1);

/** What a provider must answer. Untrusted: the parent's text can try to steer it, so it is parsed strictly. */
export const absenceAiOutputSchema = z.strictObject({
  /** `several`: more than one child, or separate absences, in one message. */
  intent: z.enum(["absence", "several", "other"]),
  intentConfidence: confidence,
  childRef: z.strictObject({ value: z.string().max(10), confidence }).nullable(),
  dates: z.strictObject({ from: day, to: day, confidence }).refine((d) => d.to >= d.from).nullable(),
  reason: z.strictObject({ value: z.enum(REASON_CHOICES), confidence }).nullable(),
});
export type AbsenceAiOutput = z.infer<typeof absenceAiOutputSchema>;

/** Implemented per provider. May throw; may answer anything. Must stop when `signal` aborts. Never logs its input. */
export interface AbsenceAiProvider {
  readonly name: "fake";
  extract(input: AbsenceAiInput, signal: AbortSignal): Promise<unknown>;
}

export type AbsenceAiResult = { ok: true; output: AbsenceAiOutput } | { ok: false; error: "ai_timeout" | "ai_error" };

/** `readAbsenceText(provider, input)`: the timeout, the strict parse, `childRef` one of `children`. Never throws. */
export type ReadAbsenceText = (provider: AbsenceAiProvider, input: AbsenceAiInput) => Promise<AbsenceAiResult>;
