"use server";

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { env, isDevLike } from "@/lib/env";
import { sendOneTimeCode, type SendError } from "@/lib/messaging/one-time-code";
import { getCurrentSite } from "@/lib/tenancy/current";

export type SendTestState = { result: "sent" | SendError } | null;

/**
 * Development and test only: sends a random code through the configured channel, so the whole
 * path (template, channel, outbox, send log) can be tried before portal sign-in (#43) exists.
 */
export async function sendTestCode(_prev: SendTestState, form: FormData): Promise<SendTestState> {
  if (!isDevLike(env())) return null;
  const site = await getCurrentSite();
  if (site.kind !== "tenant") return null;
  const phone = z.string().max(32).safeParse(form.get("phone"));
  if (!phone.success) return { result: "invalid_phone" };
  const result = await sendOneTimeCode({
    tenantId: site.tenant.tenantId,
    centerName: site.tenant.name,
    phone: phone.data,
    code: String(randomInt(0, 1_000_000)).padStart(6, "0"),
    purpose: "portal_sign_in",
    locale: "vi",
  });
  revalidatePath("/dev/outbox");
  return { result: result.ok ? "sent" : result.error };
}
