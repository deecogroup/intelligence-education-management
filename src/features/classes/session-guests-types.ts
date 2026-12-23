// One-day guests of a session and the class change notice (#399): wire types shared by the services,
// the Server Actions and the dialogs. No server code here, so client components may import them.

export type SessionGuest = {
  /** `makeup`: a student on a make-up credit ("Học bù"). `trial`: a lead on a trial lesson ("Học thử"). */
  kind: "makeup" | "trial";
  /**
   * `released`: the booking is (or will be) undone; the credit is unused again, the trial place is
   * gone. `kept`: a trial whose class has another session that day; the place stays, call the family.
   */
  outcome: "released" | "kept";
  studentId: string;
  studentName: string;
  /** Make-up only: the enrolment and the credit to book again. */
  enrolmentId: string | null;
  creditId: string | null;
  /** The one-day roster place (class_enrolment); after a release it no longer exists. */
  placeId: string | null;
  /** The session they were booked into, as it was before the change. */
  classSessionId: string;
  classId: string;
  sequenceNo: number;
  /** UTC ISO. */
  startsAt: string;
  /** Local date (tenant zone). */
  day: string;
};

/** The parts of a class a family is told about, as `class.updated` names them. */
export const CLASS_NOTICE_FIELDS = ["teacherId", "roomId", "pattern", "startDate"] as const;
export type ClassNoticeField = (typeof CLASS_NOTICE_FIELDS)[number];

/** Why ticking the box would send nothing. */
export type ClassNoticeBlock = "messages_off" | "no_lessons";

/** What the class form needs for the "tell the families" box (previewClassClashes on an edit). */
export type ClassNoticePreview = {
  /** What the edit changes that families can be told about; empty: no box. */
  changes: ClassNoticeField[];
  /** False: the box is not offered (`blocked` says why) and the server ignores the tick. */
  available: boolean;
  blocked: ClassNoticeBlock | null;
  /** The center's default for these changes (settings `messaging.class_notice_*`). */
  defaultOn: boolean;
  /** Enrolled students (not left, no make-up or trial guests). */
  studentCount: number;
  /** Of them, whose latest consent to messages is "agreed": the ones a message goes to. */
  consentedCount: number;
};
