// What makes a message an answer to a parent's Zalo message (issue #136, ADR 0030 §6): whom it goes to, whether it
// may be sent during quiet hours, and its buttons. Nothing is stored: buttons are rebuilt at sending. Runs in the
// delivery worker's system transaction. No "server-only".
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { REASON_CHOICES } from "@/features/portal-absence/schema";
import { todayIn } from "@/lib/format/date";
import { env } from "@/lib/env";
import { buildAbsenceQuickReply } from "@/lib/messaging/inbound/quick-reply";
import { readPortalOrigin } from "@/lib/messaging/queue/portal-link";
import { readCandidates } from "./candidates";
import { reasonText, dateButtonTitle, formButtonTitle } from "./texts";
import { REPLY_FRESH_MINUTES, type AbsenceCandidate, type AbsenceDraft, type ReadZaloReply, type ReplyButton } from "./types";

/** Zalo's limit of buttons under one message (unverified, ADR 0030 §6). */
export const MAX_REPLY_BUTTONS = 5;
const MAX_DATE_BUTTONS = 4;
/** The portal's absence form: a plain address, the parent signs in. */
export const PORTAL_ABSENCE_PATH = "/portal/absence";

type ButtonFacts = {
  asked: AbsenceDraft["asked"];
  candidates: readonly AbsenceCandidate[];
  studentId: string | null;
  timeZone: string;
  now: Date;
  /** `https://<center>`, or null when the center has no address. */
  origin: string | null;
};

/** Buttons for one thing only: the child first, else the next class days, else the reasons; then the form. */
export function replyButtons({ asked, candidates, studentId, timeZone, now, origin }: ButtonFacts): ReplyButton[] {
  const button = (title: string, fields: Parameters<typeof buildAbsenceQuickReply>[0]): ReplyButton => ({
    kind: "quick_reply",
    title,
    payload: buildAbsenceQuickReply(fields),
  });
  let choices: ReplyButton[] = [];
  if (asked?.includes("student")) {
    // More children than buttons: the first four, and the form for the rest.
    const shown = candidates.length > MAX_REPLY_BUTTONS ? candidates.slice(0, MAX_REPLY_BUTTONS - 1) : candidates;
    choices = shown.map((c) => button(c.fullName, { studentId: c.studentId }));
  } else if (asked?.includes("dates")) {
    const starts = candidates
      .filter((c) => !studentId || c.studentId === studentId)
      .flatMap((c) => c.sessionStarts)
      .filter((s) => s.getTime() > now.getTime())
      .sort((a, b) => a.getTime() - b.getTime());
    const days = [...new Set(starts.map((s) => todayIn(timeZone, s)))].slice(0, MAX_DATE_BUTTONS);
    choices = days.map((day) => button(dateButtonTitle(day), { fromDate: day, toDate: day }));
  } else if (asked?.includes("reason")) {
    choices = REASON_CHOICES.map((reason) => button(reasonText.label(reason), { reason }));
  }
  if (origin && choices.length < MAX_REPLY_BUTTONS) {
    choices.push({ kind: "link", title: formButtonTitle(), url: `${origin}${PORTAL_ABSENCE_PATH}` });
  }
  return choices;
}

type Found = {
  message_type: "absence_follow_up" | "absence_confirmation";
  occasion: string;
  guardian_id: string;
  conversation_id: string;
  state: string;
  student_id: string | null;
  follow_ups_asked: number;
  asked: AbsenceDraft["asked"] | null;
};

export async function readZaloReply(
  tx: Tx,
  messageId: string,
  options: { now?: Date; rootDomain?: () => string } = {},
): Promise<Awaited<ReturnType<ReadZaloReply>>> {
  const now = options.now ?? new Date();
  // The question of a conversation, or the confirmation of the report a conversation of this parent led to.
  const [m] = (await tx.execute(
    sql`select m.message_type, m.occasion, m.guardian_id, c.id as conversation_id, c.state, c.student_id,
               c.follow_ups_asked, c.extracted->'asked' as asked
          from message m
          join absence_conversation c
            on c.tenant_id = m.tenant_id and c.guardian_id = m.guardian_id
           and ((m.message_type = 'absence_follow_up' and m.related_type = 'absence_conversation' and c.id = m.related_id)
                or (m.message_type = 'absence_confirmation' and m.related_type = 'absence_report'
                    and c.absence_report_id = m.related_id and c.state = 'completed'))
         where m.id = ${messageId}
         order by c.last_message_at desc
         limit 1`,
  )) as unknown as Found[];
  if (!m) return null;

  // The Zalo user who wrote, while still linked to this parent.
  const [writer] = (await tx.execute(
    sql`select i.sender_zalo_user_id as user_id
          from inbound_message i
          join guardian_channel_link l
            on l.tenant_id = i.tenant_id and l.channel = i.channel and l.external_user_id = i.sender_zalo_user_id
           and l.guardian_id = ${m.guardian_id}
         where i.absence_conversation_id = ${m.conversation_id}
         order by i.received_at desc
         limit 1`,
  )) as unknown as { user_id: string }[];
  const [last] = (await tx.execute(
    sql`select to_char(max(received_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
          from inbound_message where matched_guardian_id = ${m.guardian_id}`,
  )) as unknown as { at: string | null }[];
  const fresh = !!last?.at && now.getTime() - new Date(last.at).getTime() <= REPLY_FRESH_MINUTES * 60_000;

  let buttons: ReplyButton[] = [];
  // An older question has no buttons: the newest one asks for something else.
  if (m.message_type === "absence_follow_up" && m.state === "awaiting_reply" && m.occasion === `q${m.follow_ups_asked}`) {
    const [zone] = (await tx.execute(sql`select time_zone from tenant where id = app_current_tenant_id()`)) as unknown as { time_zone: string }[];
    buttons = replyButtons({
      asked: m.asked ?? [],
      candidates: await readCandidates(tx, m.guardian_id),
      studentId: m.student_id,
      timeZone: zone.time_zone,
      now,
      origin: await readPortalOrigin(tx, (options.rootDomain ?? (() => env().APP_ROOT_DOMAIN))()),
    });
  }
  return { zaloUserId: writer?.user_id ?? null, fresh, buttons };
}
