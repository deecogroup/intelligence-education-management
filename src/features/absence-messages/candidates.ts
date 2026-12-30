// The parent's children as the message job and the delivery worker read them (app_absence_candidates, system actor).
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { AbsenceCandidate } from "./types";

export async function readCandidates(tx: Tx, guardianId: string): Promise<AbsenceCandidate[]> {
  const found = (await tx.execute(
    sql`select student_id, branch_id, full_name, messages_consent, data_use_consent,
               array(select to_char(s at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from unnest(session_starts) s order by s) as session_starts
          from app_absence_candidates(${guardianId})`,
  )) as unknown as {
    student_id: string;
    branch_id: string;
    full_name: string;
    messages_consent: boolean;
    data_use_consent: boolean;
    session_starts: (string | Date)[];
  }[];
  return found.map((r) => ({
    studentId: r.student_id,
    branchId: r.branch_id,
    fullName: r.full_name,
    messagesConsent: r.messages_consent,
    dataUseConsent: r.data_use_consent,
    sessionStarts: r.session_starts.map((s) => new Date(s)),
  }));
}
