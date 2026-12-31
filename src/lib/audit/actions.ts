// The closed list of audit actions and entity types. Audit code takes these types only, so
// later code cannot write free-text actions; add new names here in the PR that needs them.
// Naming: `<area>.<verb or event>`, lowercase with underscores, past events.
// The database has the same list (CHECK audit_log_action_check): a new action also needs a
// migration (architect); tests/db/audit-actions.test.ts fails until both agree.

export const AUDIT_ACTIONS = [
  /** A staff member signed in. Actor = the user. */
  "auth.sign_in",
  /** A staff member signed out (session deleted on the server). Actor = the user. */
  "auth.sign_out",
  /** A sign-in attempt failed. Actor = the account if the email matched one, else `anonymous`. */
  "auth.sign_in_failed",
  /** A request was refused because the role or branch does not allow it (HTTP 403). */
  "permission.denied",
  /** Development/demo seed created a sample tenant (scripts/db/seed-lib.mts). Actor = system. */
  "seed.created",
  /** An import file was uploaded and its job created (issue #27). Entity = the import job. */
  "import.uploaded",
  /**
   * The import check ran (issue #27): rows validated and matched against existing students
   * and guardians across the tenant (app_import_match_students). Entity = the import job.
   */
  "import.checked",
  /** The import error file (.xlsx of error and warning rows) was downloaded. Entity = the import job. */
  "import.error_file_downloaded",
  /**
   * An import was saved (issue #28): its students, guardians and links were written in one
   * transaction with the job set to `committed`. Entity = the import job. Counts only.
   */
  "import.committed",
  /**
   * An import row filled empty fields of an existing student (issue #28 AC4, "update
   * existing"). Entity = the existing `student`; metadata names the job and the fields
   * (IMPORT_FILLABLE_FIELDS), never their values.
   */
  "import.student_filled",
  /**
   * An enrolment import (issue #30 AC5) set an existing student to `enrolled` because the file
   * has a current enrolment for them. Entity = the `student`; metadata names the job and the
   * status the student had before (undo restores it from import_row.undo_data).
   */
  "import.student_enrolled",
  /**
   * A teacher import (#177) matched a row to an existing teacher and linked them to the job's
   * branch. Entity = the teacher. Which branch, whether it and the login's access are new, and the
   * names of the contact fields filled; never their values.
   */
  "import.teacher_linked",
  /**
   * A committed import was undone as a whole (issue #31, defaults row 18): the records it
   * created were removed, filled fields cleared and changed statuses restored, in one
   * transaction with the job set to `undone`. Entity = the import job. Counts only.
   */
  "import.undone",
  /**
   * A course was added to the catalogue (issue #29). Entity = the `course`; metadata: the
   * number of branches where it is offered.
   */
  "course.created",
  /**
   * A course's details, offers or status changed (issue #29; deactivation is a `status`
   * change). Entity = the `course`; metadata: the changed field names (COURSE_AUDIT_FIELDS),
   * never their values.
   */
  "course.updated",
  /**
   * The owner changed a course's list price (issue #29 AC2). Entity = the `course`; metadata:
   * old fee (null when there was none) and new fee in VND. A list price is not personal data.
   */
  "course.fee_changed",
  /**
   * A parent or student signed in to the portal (issue #43, ADR 0010). Actor = `anonymous`
   * (portal accounts are not staff); entity = the `portal_account`.
   */
  "portal.sign_in",
  /**
   * A portal sign-in failed (wrong or expired code, too many tries, not eligible, account
   * disabled, phone conflict). Actor = `anonymous`; entity = the `portal_account` when known.
   */
  "portal.sign_in_failed",
  /** A portal session was ended by its holder. Actor = `anonymous`; entity = the `portal_account`. */
  "portal.sign_out",
  /**
   * A portal account moved to its holder's new phone at sign-in (staff had changed the
   * holder's phone; issue #64). Actor = `anonymous`; entity = the `portal_account`. Masked old
   * phone (absent when the account was detached) and masked new phone.
   */
  "portal.phone_moved",
  /**
   * A portal account was detached from a phone its holder no longer has, because another
   * holder signed in with that phone (issue #64). Actor = `anonymous`; entity = the detached
   * `portal_account`; masked phone it lost.
   */
  "portal.account_detached",
  /**
   * A parent or student opened a signed portal link from a message and a portal session started
   * (issue #79, migration 0040). Actor = `anonymous`; entity = the `portal_account`. Masked
   * phone of the account; never the token or its hash. Refusals of a live link (access removed)
   * are `portal.sign_in_failed` with method `portal_link`.
   */
  "portal.link_sign_in",
  // Schedule chain (issues #35-#41, migration 0015_schedule_chain). Entity ids are the row ids;
  // metadata holds ids, dates, counts and enums only (./metadata.ts), never names or notes.
  /** A room was added (issue #35). Entity = the `room`. */
  "room.created",
  /** A room was edited or (de)activated (issue #35). Entity = the `room`; which fields changed. */
  "room.updated",
  /** An unused room was deleted (issue #35; a room used by a class cannot be). Entity = the `room`. */
  "room.deleted",
  /** A closure was added to the holiday calendar (issue #35). Entity = the `holiday`. */
  "holiday.created",
  /** A closure was edited (issue #35). Entity = the `holiday`. */
  "holiday.updated",
  /** A closure was removed (issue #35). Entity = the `holiday`. */
  "holiday.deleted",
  /** A teacher profile was created (issue #36). Entity = the `teacher`. */
  "teacher.created",
  /**
   * A teacher profile was edited: details, home branch, branches taught at, linked login or
   * (de)activation (issue #36). Entity = the `teacher`; which fields changed. Never pay.
   */
  "teacher.updated",
  /** A class was created with its weekly pattern (issue #37). Entity = the `class`. */
  "class.created",
  /** A class was edited: details, teacher, room, limits, status or pattern (issue #37). Entity = the `class`. */
  "class.updated",
  /**
   * Sessions of a class were generated, or its future untaught sessions replaced (issue #38).
   * Entity = the `class`; counts and dates only.
   */
  "class.sessions_generated",
  /** A student was placed in a class (issue #39). Entity = the `class_enrolment` (roster row). */
  "class.student_added",
  /** A roster row's joined or left date was corrected (issue #39). Entity = the `class_enrolment`. */
  "class.student_updated",
  /** A student left a class (left date set, issue #39 AC4). Entity = the `class_enrolment`. */
  "class.student_removed",
  /**
   * Attendance of a session was saved for the first time (issue #41 AC4). Entity = the
   * `class_session`; status counts only.
   */
  "attendance.recorded",
  /**
   * One saved attendance mark was changed (issue #41 AC5): previous and new status, whether it
   * was after the teacher's edit window, and the reason code. Entity = the `attendance` row.
   */
  "attendance.corrected",
  /**
   * Office staff loaded the student list (issue #32): names, dates of birth and parent phones
   * of minors. One entry per list load, not per row (ADR 0007 step 5). Entity = the branch
   * listed, or the tenant for several branches. Counts only, never the search text.
   */
  "student.list_viewed",
  /** Office staff opened a student's profile (issue #32 AC8). Entity = the `student`. */
  "student.viewed",
  /**
   * Office staff added a student by hand (issue #33). Entity = the `student`. Whether the
   * parent was an existing one (sibling link) and whether a likely duplicate was overridden.
   */
  "student.created",
  /**
   * Office staff looked up a parent phone while adding a student (issue #33 AC2). Entity = the
   * tenant. Counts only: whether a parent matched, how many linked students, and how many of those are
   * in branches the user cannot see. Never the phone or names. Lets the owner spot enumeration.
   */
  "student.parent_looked_up",
  /**
   * A student's details changed (issue #33 AC6). Entity = the `student`; metadata: the changed
   * field names (STUDENT_AUDIT_FIELDS); when the student's own phone changed, the old and new
   * numbers masked; when status or message recipient changed, the old and new enum values.
   * Never names, dates of birth or other free-text values.
   */
  "student.updated",
  /** A parent was linked to a student (issue #33 AC2, AC4). Entity = the `student`. */
  "student.guardian_linked",
  /** A parent was unlinked from a student (issue #33 AC4). Entity = the `student`. */
  "student.guardian_unlinked",
  /** A link's relationship or primary-contact flag changed (issue #33 AC4). Entity = the `student`. */
  "student.guardian_changed",
  /**
   * A parent's own details changed (issue #33 AC6). Entity = the `guardian`; metadata: the
   * changed field names and, for the phone, the old and new numbers masked.
   */
  "guardian.updated",
  /**
   * A consent decision was recorded (issue #33 AC5 by staff, #45 by a parent in the portal).
   * Entity = the `student`; metadata: scope, decision, source and the guardian's id.
   */
  "consent.recorded",
  /**
   * Office staff enrolled a student in a course by hand (issue #34). Entity = the `enrolment`.
   * Metadata: ids, start date, sessions purchased, the list and agreed price in VND (restricted
   * tuition figures, like `course.fee_changed`), whether the owner set a price other than the
   * fee and why (PRICE_OVERRIDE_REASON_CODES, defaults row 21), the student's status before (a
   * lead becomes enrolled) and whether an active enrolment in the same course was overridden.
   */
  "enrolment.created",
  /**
   * Staff recorded an absence a parent announced (issue #96), or a parent or student reported
   * one in the portal (issue #97, anonymous actor, `source: "portal"` and the portal account's
   * id). Entity = the `absence_report` kept; metadata: its dates after any merge, how many
   * existing reports were merged into it and how many sessions it covers. Never the reason (it
   * may describe a minor's health).
   */
  "absence.recorded",
  /** Staff deleted an announced absence before it started (issue #96 AC5). Entity = the `absence_report`. */
  "absence.deleted",
  /**
   * The owner or a branch manager saved a course syllabus (issue #90 AC4). Entity = the
   * `syllabus`; metadata: the course, how many lessons it now has, how many were added, changed
   * and removed, and how many not-yet-taught sessions were linked again by number. Never the
   * lesson texts.
   */
  "syllabus.changed",
  /**
   * A planner (owner, branch manager or sales of the class's branch) ran "re-link lessons" on a
   * class (issue #99 AC2): every session not yet taught was linked again to the next syllabus
   * lesson in date order (app_relink_class_lessons, migration 0026). Entity = the `class`;
   * metadata: how many sessions changed lesson. Generation, syllabus saves and imports re-link
   * too but log under their own actions.
   */
  "class.lessons_relinked",
  /**
   * The session's teacher or substitute saved its lesson report inside the attendance edit
   * window (issue #92 AC2, defaults rows 22 and 40): first save or edit. Entity = the
   * `lesson_report`; metadata: the class, the lesson reported on, the coverage, whether this
   * save created the report, and which fields changed (LESSON_REPORT_AUDIT_FIELDS), never their
   * texts. The parent message (#94) follows this event, and `lesson_report.corrected` with
   * created = true (an owner's or branch manager's first save of a report).
   */
  "lesson_report.saved",
  /**
   * The owner or a branch manager created or changed a lesson report (issue #92 AC2): inside or
   * after the teacher's window. Entity = the `lesson_report`; metadata as `lesson_report.saved`
   * plus the previous coverage, whether it was after the window and the reason code
   * (OVERRIDE_REASON_CODES; required after the window). Never the texts or a free-text reason.
   */
  "lesson_report.corrected",
  /**
   * Office staff recorded a payment (issue #72, app_record_payment): one payment, its receipt
   * and a commission accrual request in one transaction. Entity = the `payment`; metadata: the
   * enrolment, amount in VND (a restricted tuition figure, like `enrolment.created`), method,
   * whether a note was entered and whether the payment left a credit (#84; never the note's
   * text); for a correction (#86, app_correct_payment) also the payment it replaces. Not written
   * for an idempotent repeat.
   */
  "payment.recorded",
  /**
   * A payment was voided (issue #72, app_void_payment; defaults row 45). Entity = the
   * `payment`; metadata: the enrolment, amount in VND and whether the void used the "own
   * payment, same day" rule; for a correction (#86) also the payment recorded in its place (a
   * correction is audited as this entry plus `payment.recorded`, no action of its own). The
   * free-text reason stays on the payment row (void_reason, write-once: payment_guard), which
   * the entry names as its entity; never in the log (#86 AC1, architecture.md §4).
   */
  "payment.voided",
  /**
   * Sales, a branch manager, an accountant or the owner saved an enrolment's payment schedule
   * (issue #83, app_replace_payment_schedule, migration 0036): the instalments now add up to the
   * agreed price. Entity = the `enrolment`; metadata: how many instalments the schedule has and
   * how many were added, changed and removed, and their total in VND (= the agreed price at the
   * time: a restricted tuition figure). Never dates or per-instalment amounts.
   */
  "payment_schedule.changed",
  /**
   * Office staff downloaded a receipt as a PDF (issue #85 AC6, getReceipt + the PDF route,
   * migration 0039). Entity = the `receipt`; metadata: the payment and enrolment ids and whether
   * the payment was voided (the PDF then carries "Đã huỷ"). Never the amount, the number's
   * figures or any name: the receipt row holds them. Restricted as tuition anyway, because the
   * entry itself says that an enrolment has a payment. Printing in the browser is not audited.
   */
  "receipt.downloaded",
  /**
   * Office staff exported the tuition ledger to Excel (issue #89 AC4, migration 0044). Entity =
   * the branch exported, or the tenant for several branches. Metadata: the filter (tuition and
   * enrolment statuses, course and salesperson ids, due date range, how many branches), how many
   * rows the file has and whether the export cap cut it short. Never amounts, names or student
   * ids. Restricted as tuition: a row count under a status filter ("37 unpaid enrolments at
   * branch X") is a tuition fact HR and teachers do not learn.
   */
  "ledger.exported",
  /**
   * Office staff exported a finance report to Excel (issues #167, #168; migration 0070, #270):
   * "Earned and outstanding" or "Cash collected". One entry per exported branch: entity = the
   * branch, branch = it. Metadata: which report, the month (or month range), how many rows of the
   * branch the file has, whether a detail sheet was cut short and how many branches. Never amounts,
   * names or student ids. Restricted as tuition, like ledger.exported.
   */
  "finance_report.exported",
  // Message queue (#230, migration 0045, ADR 0011 §8a). Only the outcomes a person should look
  // at are audited: the message row is the delivery log, so sent, failed, skipped and cancelled
  // messages are not (one entry per message would double the writes and repeat what the row
  // says). Entity = the `message`; actor = `system` (the worker). Metadata: codes and counts
  // only, never the recipient, phone, text or type (a type would say e.g. that an enrolment
  // has an overdue reminder, a tuition fact; with the id alone, only readers of `message`
  // (owner, branch managers) learn more).
  /**
   * The worker stopped during a channel call and the row stayed `sending` longer than the
   * tenant setting `messaging.send_unknown_after_minutes`: the sweeper marked it `failed` /
   * `send_unknown` and will not re-send it (the family may or may not have received it).
   * Metadata: the channel of the call and the attempt number.
   */
  "message.send_unknown",
  /**
   * The channel call of a `failed` / `send_unknown` message answered after all, and its outcome
   * replaced the unknown one (message_guard admits this once): `sent`, or `failed` with the
   * channel's error code (final: no retry, no SMS fallback). Metadata: the channel, the attempt
   * and the outcome code.
   */
  "message.send_resolved",
  /**
   * The per-recipient rate check refused a message (`failed` / `rate_limited`): the recipient's
   * phone already had the cap within the window (tenant settings `messaging.max_per_recipient`,
   * `messaging.recipient_window_hours`). A burst of these points at an enqueue loop. Metadata:
   * the count found, the cap and the window in hours.
   */
  "message.rate_limited",
  // Message log (#131, migration 0096, ADR 0011 §3e). Actor = the owner or a branch manager;
  // entity = the `message`, branch = its branch. Metadata: no recipient, phone, text or message
  // type (as above), so not restricted; opening the message needs `message` read rights.
  /**
   * Staff opened one message in the log or on the student profile: its rendered text names a
   * minor (#131 AC3). One entry per opening. Metadata: where it was opened.
   */
  "message.viewed",
  /**
   * The owner or a branch manager retried a `failed` message (#131 AC4): the row went back to
   * `queued` once (retried_at/retried_by/retry_error_code) and the worker runs it again through
   * every check. Metadata: the error code it had.
   */
  "message.retried",
  /**
   * The owner changed a center rule on Settings → Center rules (issue #78, ADR 0013). One entry
   * per changed setting. Entity = `tenant_setting`, id = the setting key; no branch (center-wide).
   * Metadata: the key, the old and new effective values and whether each was the default.
   * Setting values are rules (days, times, role names, formats), never personal data or a
   * restricted figure: tenant_setting holds no pay rates, commission or prices (ADR 0013), so
   * the entry is not restricted.
   */
  "setting.changed",
  /**
   * The owner switched a message type on or off (#119 AC6 "Nhắc học phí", later #130's message
   * settings), migration 0136. One entry per type changed. Entity = `message_setting`, id = the
   * message type; no branch (center-wide). Metadata: the type and the old and new `enabled`. Not
   * restricted (no figures).
   */
  "message_setting.changed",
  /**
   * Office staff opened the print view of an enrolment's registration form ("Phiếu ghi danh",
   * issue #88 AC4, migration 0049): opening the A4 print page generates the form and counts as
   * one print (browser printing itself cannot be observed). Entity = the `enrolment`, branch =
   * its branch. Metadata: the student id, the price revision and number of instalments printed,
   * and whether the schedule or the policy text was the built-in default; never an amount, a
   * name or the policy text. Restricted as tuition: the entry says which price revision a family
   * was given, a tuition fact HR and teachers do not learn.
   */
  "registration_form.printed",
  // Week-4 money and follow-up (migration 0050, issue #114; written by #118, #121, #122, #123).
  // Entity ids are the row ids; metadata holds ids, dates, counts, enums and (restricted actions
  // only) VND amounts, never names, reasons or outcome text (./metadata.ts allowlists).
  /**
   * A refund was requested (#121 AC1, app_request_refund). Entity = the `refund`, branch = the
   * enrolment's. Metadata: enrolment id, amount, price released, sessions returned, whether it
   * ends the enrolment, whether it was approved at once (no approval required). Tuition.
   */
  "refund.requested",
  /** A refund was approved and recorded (#121 AC2, app_decide_refund). Entity = the `refund`. Tuition. */
  "refund.approved",
  /** A refund request was rejected (#121 AC2). Entity = the `refund`. Tuition. */
  "refund.rejected",
  /**
   * An enrolment was transferred (#122, app_transfer_enrolment). One entry per branch involved
   * (entity = the old enrolment at its branch, and the new enrolment at the new branch for a branch
   * transfer), so the 0034 branch rule applies. Metadata: both enrolment ids, kind, transfer date,
   * amount carried, price released, number of sessions carried (`carriedCount`). Tuition.
   */
  "enrolment.transferred",
  /** An enrolment was paused (#123). Entity = the `pause`; dates and sessions frozen only. */
  "enrolment.paused",
  /** A pause's end date changed or the pause was cancelled (#123). Entity = the `pause`. */
  "enrolment.pause_changed",
  /**
   * Follow-up tasks were created or closed by the overdue job (#118, app_follow_up_overdue_sync),
   * or a task was created by staff. Entity = the `follow_up_task`. Tuition (an overdue task is a
   * tuition fact).
   */
  "follow_up_task.created",
  /** Staff recorded a contact outcome, reassigned or marked a task done (#118 AC4). Entity = the `follow_up_task`. Tuition. */
  "follow_up_task.updated",
  /** The system closed a task (no longer overdue, #118 AC5). Entity = the `follow_up_task`. Tuition. */
  "follow_up_task.closed",
  /**
   * The daily job escalated an overdue task to the branch manager (#119 AC3, migration 0136,
   * app_follow_up_overdue_escalate): reassigned and notified, once per task. Entity = the
   * `follow_up_task`. Tuition. No amounts.
   */
  "follow_up_task.escalated",
  /**
   * An owner or branch manager let a student with overdue tuition be enrolled or renewed (#120
   * AC2, migration 0056). Written by the enrol service BEFORE the enrolment, in the same
   * transaction: the database guard enrolment_overdue_guard accepts the enrolment only when it
   * finds this entry (same transaction, same user, same student and course). Entity = the
   * `student`, branch = the student's. Metadata: the course, the overdue amount and oldest due
   * date as the guard computed them, how many enrolments are overdue, and a reason code
   * (OVERDUE_OVERRIDE_REASON_CODES). Tuition.
   */
  "enrolment.overdue_override",
  // Commission rules (#151, migration 0057). Entity = the `commission_rule`, branch = the rule's
  // branch (one row per branch, so the branch rule of the commission family applies). Metadata:
  // kind, filters, rate or amount, threshold and months; ids, enums, dates and VND only.
  // Commission: read by the owner, branch managers and accountants of the branch, never by sales,
  // HR, teachers, the portal or background jobs.
  /** The owner added a commission rule (#151 AC1, AC3: a change is a new rule from a chosen month). */
  "commission_rule.created",
  /** The owner set or changed a rule's end month (#151 AC3). Metadata: the old and new end month. */
  "commission_rule.ended",
  /** The owner deleted a rule no commission line or statement uses. Metadata: what the rule was. */
  "commission_rule.deleted",
  // Lead pipeline (#108, migration 0059). Entity = the lead's `student` (a lead is keyed by its
  // student), branch = the lead's branch. Metadata: stages, reason codes, ids and flags only; never
  // names, phones or the note's text. Not restricted: every role that reads leads reads them.
  /**
   * Staff added a lead with the lead form (#108 AC1): a student in status `lead`, a parent and a
   * `lead` row in the first stage. Written after student.created and student.guardian_linked.
   */
  "lead.created",
  /**
   * A lead moved to another stage (#108 AC2-AC4), by hand or automatically when the student's
   * first enrolment was saved (`automatic`). Metadata names the history row (`eventId`).
   */
  "lead.moved",
  /**
   * Staff loaded the lead board or list (#108): names and parent phones of minors. One entry per
   * load, like student.list_viewed. Entity = the branch listed, or the tenant for several branches.
   */
  "lead.list_viewed",
  // Lead assignment (#109, migration 0061). Entity = the lead's `student`, branch = the lead's
  // branch. Metadata: ids, the mode and a flag only. Not restricted, like the other lead actions.
  /**
   * A lead's salesperson was set, changed or cleared after creation (#109): by a manager's choice,
   * by round-robin, or a salesperson taking an unassigned lead. Metadata names the history row
   * (`eventId`, the lead_stage_event of kind `assignment`).
   */
  "lead.assigned",
  // Renewals (#127, migration 0068). Entity = the `renewal` (or the `renewal_rule`), branch = its
  // branch. Metadata: ids, enums, dates, thresholds and flags; never names, phones or note text.
  // Restricted as `tuition`: its readers (owner, branch manager, accountant and sales of the
  // branch) are exactly the renewal readers (app_can_read_renewal), so HR and teachers, who read
  // no renewal, read none of these entries either (defaults rows 23, 42).
  /** The owner or a branch manager saved a course's renewal rule at one branch (#127 AC1). One entry per branch row. */
  "renewal_rule.saved",
  /** The owner or a branch manager removed a course's renewal rule at one branch. Existing renewals stay. */
  "renewal_rule.deleted",
  /**
   * Staff loaded the renewal list (#127 AC3): names of minors with their course. One entry per
   * load, like lead.list_viewed. Entity = the branch listed, or the tenant for several branches.
   */
  "renewal.list_viewed",
  /** The renewal job opened a renewal for an enrolment that reached its course's rule (#127 AC2). Actor = system. */
  "renewal.created",
  /**
   * A renewal became `renewed` (#127 AC4): matched by the renewal job (`automatic`), or linked by
   * hand by staff. Renewals marked by the enrolment trigger at save time have no entry of their own
   * (the enrolment's `enrolment.created` is the record; the row keeps `renewed_at`).
   */
  "renewal.renewed",
  /** Staff marked a renewal lost with a leaving reason (#127 AC4). */
  "renewal.marked_lost",
  /** A renewed or lost renewal was opened again: by the owner or a branch manager, or by the job when the renewing enrolment was cancelled (`automatic`). */
  "renewal.reopened",
  /** The renewal job closed a renewal whose enrolment was cancelled or transferred away. */
  "renewal.closed",
  /** Staff recorded a contact with the family (the renewal's last contact; the note stays on the row). */
  "renewal.contacted",
  /** Staff changed a renewal's next course, or the owner or a branch manager its credited salesperson. */
  "renewal.updated",
  /**
   * The owner, a branch manager or a salesperson of the branch opened the renewal reminder preview
   * (#128 AC3, migration 0139): the text the family would get now, with the next course and its
   * price. Entity = the `renewal`, branch = its branch. Read-only; one entry per preview.
   */
  "renewal.reminder_previewed",
  // Commission statements (#153, migration 0072). Entity = the `commission_statement` (export of a
  // month: the `branch`), branch = the statement's branch. Metadata: ids, the month, counts and VND
  // only (totals may be negative). Commission: read by the owner, branch managers and accountants of
  // the branch, never by sales, HR, teachers, the portal or background jobs.
  /**
   * The owner or an accountant built or rebuilt a draft statement (app_commission_build_statements):
   * unfiled lines joined it and its tier bonus was worked out again. One entry per statement.
   */
  "commission_statement.built",
  /** The owner or an accountant discarded a draft statement; its lines are released (unfiled again). */
  "commission_statement.discarded",
  /** The owner approved a statement: it and its lines are locked, and the salesperson sees it. */
  "commission_statement.approved",
  /** A statement (or a month's statements of one branch) was exported to Excel or PDF. */
  "commission_statement.exported",
  // Sales targets (#150, migration 0075). Entity = the `sales_target` row (`cleared`: the id of the
  // deleted row), branch = the target's branch. Metadata: the month, the salesperson (null = the
  // branch target), the figures before and after, ids and counts only. Commission: read by the
  // owner, branch managers and accountants of the branch, never by sales, HR, teachers, the portal
  // or background jobs.
  /** The owner (or a branch manager, when the center allows it) set or changed a monthly target. */
  "sales_target.set",
  /** A monthly target was removed (a branch target removed falls back to the team total). */
  "sales_target.cleared",
  // Students report (#169, migration 0077): new enrolments, renewals and leavers per month and
  // branch. Entity = the branch listed, or the tenant for several branches. Metadata: codes,
  // months and counts; never names, codes of students or note text. Restricted as `tuition`, like
  // the renewal entries: its readers (owner, branch manager, accountant and sales of the branch)
  // are exactly the report's readers, and leaving reasons (unhappy, price) are about a family.
  /** Staff opened a drill-down list of the students report (#169 AC2): names of minors. One entry per load. */
  "student_report.list_viewed",
  /** Staff downloaded the students report as Excel (#169 AC3): figures and the student lists. One entry per branch. */
  "student_report.exported",
  // Promotions (#110, migration 0079). Entity = the `promotion`, no branch (a promotion spans
  // branches). Metadata: the type and value, dates, flags, ids and counts; never the name (free
  // text). Restricted as `promotion`: read by the owner only (drafts' values stay away from sales,
  // and a promotion's branches are not the entry's branch).
  /** The owner created a promotion (draft or active), or a branch manager a draft (#110 AC1, AC4). */
  "promotion.created",
  /** A promotion's terms, branches or courses changed (metadata: the changed field names, the value after). */
  "promotion.updated",
  /** The owner activated a draft or a withdrawn promotion (#110 AC4). */
  "promotion.activated",
  /** The owner withdrew an active promotion (it stays for history; it is no longer applied). */
  "promotion.withdrawn",
  /** A promotion no discount line uses was deleted (the owner, or a branch manager their own draft). */
  "promotion.deleted",
  // Make-up credits (#125, migration 0082). Entity = the `makeup_credit` (`withheld`: the
  // `attendance` mark), branch = the credit's branch (the enrolment's). Metadata: ids, dates,
  // codes and counts; never the exception's reason text (`reasonSet` only). Restricted as
  // `tuition`, like the renewal entries: its readers (owner, branch manager, accountant and sales of
  // the branch) are exactly the credit readers, so HR and teachers read none (defaults rows 23, 42).
  /** An excused absence earned a credit when attendance was saved (actor = who saved; the database creates it as the system). */
  "makeup_credit.created",
  /** An excused absence earned no credit (#125 AC2): `reason` disabled | limit_reached (entity = the attendance mark). */
  "makeup_credit.withheld",
  /** The owner or a branch manager granted a credit for a plain absence as an exception (#125 AC4). */
  "makeup_credit.granted",
  /** The daily job marked an unused credit expired (#125 AC3; it now counts as a used session). Actor = system. */
  "makeup_credit.expired",
  /** An unused credit was cancelled because its attendance mark was corrected (actor = who corrected it). */
  "makeup_credit.cancelled",
  /**
   * Make-up scheduling (#126, migration 0132). Staff booked the credit into a session of another
   * class (a one-day `makeup` place) or a separate make-up session (a `room_booking`); `moved`
   * when it was already booked elsewhere.
   */
  "makeup_credit.scheduled",
  /** Staff unbooked a booked credit (it is available again; the make-up place is removed). */
  "makeup_credit.unscheduled",
  /** The make-up was taken: present or late on the make-up place, or marked attended on the separate session (actor = who saved). */
  "makeup_credit.used",
  /** The student did not come (absent or excused on the make-up), or a mark was corrected: the credit is available again. */
  "makeup_credit.released",
  // Teacher pay rates (#141, migration 0089). Entity = the `pay_rate`, branch = the rate's branch
  // (one row per branch: "all branches" writes one entry per row, so the branch rule of the pay
  // family applies). Metadata: the teacher's id, scope, course id, unit, amounts in VND and dates;
  // never the level's text (`scope` says a level rate) or names. Restricted as `pay`: read by the
  // owner, branch managers, accountants and HR of the branch; never sales, teachers, the portal or
  // jobs.
  /** HR, an accountant or the owner added a rate (#141 AC1; a raise is a new rate from a later day, AC3). */
  "pay_rate.created",
  /** A rate's unit, amount or start day was corrected while no approved statement used it (pay_rate_locked). */
  "pay_rate.changed",
  /** A rate no statement line uses was deleted. Metadata: what the rate was. */
  "pay_rate.deleted",
  // Room bookings (#107, migration 0090). Entity = the `room_booking`, branch = the booking's
  // (the room's). Metadata: ids, times, the purpose code and the head count; never the note text
  // (`fields` may name `note` when it changed). Not restricted: no figure of a restricted family,
  // and every staff role of the branch reads the bookings themselves.
  /** A planner booked a room (#107 AC2). */
  "room_booking.created",
  /** A booking was moved (another room or time) or edited (#107 AC4): which fields changed, the values before and after. */
  "room_booking.updated",
  /** A booking was cancelled (#107 AC4); the row stays with status `cancelled`. */
  "room_booking.cancelled",
  // Clash checks (#100, migration 0092). Entity = the `class`, branch = the class's. Written in the
  // same transaction as the class save when an owner or branch manager (setting
  // `schedule.clash_override_roles`, defaults row 222) saves despite teacher or student clashes.
  // Metadata: the reason code, which kinds were overridden, counts, teacher and student ids and the
  // first and last session start (UTC); never a class name, a student name or free text. Not
  // restricted: no figure of a restricted family.
  /** A planner saved a class although its sessions clash for a teacher or a student (#100 AC4). */
  "class.clash_overridden",
  // Payroll periods and pay statements (#142, migration 0093). Periods: entity = the
  // `payroll_period`, branch = none (periods are center-wide and carry no figures; the pay family
  // with no branch is read by the owner, branch managers, accountants and HR holding a branch).
  // Statements: entity = the `pay_statement` (one part per branch), branch = the statement's branch,
  // one entry per statement touched by a build (app_pay_build_statements). Metadata: ids, days,
  // statuses, counts and VND (totals may be negative); never names or notes. Restricted as `pay`:
  // never sales, teachers, the portal or jobs.
  /** HR, an accountant or the owner opened a payroll period (its dates; monthly by default, defaults row 13). */
  "payroll_period.created",
  /** A period moved between open, in review and approved (#142 opens and reviews, #143 approves). */
  "payroll_period.status_changed",
  /** An open period with no statement was deleted (its dates were wrong: dates never change). */
  "payroll_period.deleted",
  /** A calculation created a draft statement for a teacher at a branch, with its session lines (#142 AC1). */
  "pay_statement.built",
  /** A recalculation rebuilt a draft's session lines; its adjustments stayed (#142 AC3). */
  "pay_statement.rebuilt",
  /** A draft was discarded: by a recalculation that left it with no line, or by HR, an accountant or the owner. */
  "pay_statement.discarded",
  // Trial lessons (#154, migration 0094). Entity = the trial place (`class_enrolment`, tag
  // `trial`), branch = the class's. Metadata: ids, the local day, the session's UTC start, the
  // stage move and the confirmation outcome; never a name, a phone or free text. Keys avoid
  // "lead", "note", "session" and "message" (the sanitiser drops them). Not restricted. The
  // trial's completion is not an entry of its own: attendance.recorded and the automatic
  // lead.moved (metadata.trialPlaceId) record it.
  /** Owner, branch manager or sales booked a lead into a real session as a trial (#154 AC1). */
  "trial.booked",
  /** A trial place without attendance was cancelled (the row is deleted; this entry keeps it). */
  "trial.cancelled",
  // Reviewing, approving and exporting pay statements (#143, migration 0097). Entity = the
  // `pay_statement` (a period export: the `payroll_period`), branch = the statement's branch (a
  // period export writes one entry per branch in the file, like ledger.exported). Metadata: ids,
  // the adjustment's kind and amount, counts and VND; never the note text, names or the lines
  // themselves. Restricted as `pay`.
  /** HR, an accountant or the owner approved a teacher's statement part at a branch (#143 AC2): it is locked and the teacher sees it. */
  "pay_statement.approved",
  /** A bonus or deduction (free amount with a note, defaults row 64) was added to a draft (#143 AC1). */
  "pay_statement.adjustment_added",
  /** A bonus or deduction was removed from a draft (its draft is discarded too when no line is left). */
  "pay_statement.adjustment_removed",
  /** A period's statements (Excel) or one teacher's statement (PDF) were downloaded (#143 AC4). One entry per branch in the file. */
  "pay_statement.exported",
  // Pay and commission finance report (#170, migration 0099). One entry per section in the file and
  // per branch of it: entity = the branch, branch = it (like finance_report.exported). Metadata: the
  // month range, how many months of the branch have figures, whether a provisional (draft or not yet
  // filed) amount is in them and how many branches. Never amounts, names or ids of people. Each
  // action is restricted as its section's family, so an HR export (pay only) is read by the pay
  // readers and never only by tuition readers, and a commission export never by HR.
  /** The teacher pay section of Reports → Pay and commission was exported (#170 AC4). Restricted as `pay`. */
  "pay_report.exported",
  /** The commission section of Reports → Pay and commission was exported (#170 AC4). Restricted as `commission`. */
  "commission_report.exported",
  // One-off session changes (#101, migration 0104). Entity = the `class_session`, branch = the
  // class's. Written in the same transaction as the session write and its `schedule_change` row.
  // Metadata: ids (class, the log row, a replacement), UTC instants before and after, room and
  // teacher ids, the reason code and whether a replacement was added; never the reason note, a
  // class or person name. Keys avoid "session" and "note" (the sanitiser drops them). Not
  // restricted: no figure of a restricted family.
  /** A planner moved a session that is not taught (date, time, room or teacher; #101 AC1). */
  "class_session.moved",
  /** A planner cancelled a session that is not taught, with a reason (#101 AC2). */
  "class_session.cancelled",
  /** A planner added a one-off session, or the replacement of a cancelled one (#101 AC2, AC3). */
  "class_session.added",
  // Teacher weekly availability (#103, migration 0105). Entity = the `teacher`, branch = the
  // branch whose week was saved. One entry per save (a save replaces the teacher's week at that
  // branch from a date). Metadata: the date, counts and weekdays only; never times of another
  // branch, names or free text. Not restricted.
  /** A teacher's weekly hours and days off at a branch were saved from a date (#103 AC1, AC3). */
  "availability.saved",
  // Teacher leave (#104, migration 0106). Entity = the `leave_request`, branch = the teacher's home
  // branch at request time (so the audit screen's branch rule applies). Metadata: dates, a part-day
  // flag and counts; never the reason, a time of day, a class or person name. Not restricted.
  /** A leave request and one part per affected branch were submitted (#104 AC2, AC3). */
  "leave.requested",
  /** A leave request was withdrawn; its pending parts are withdrawn with it (#104 AC4). */
  "leave.withdrawn",
  /**
   * The owner opened or paged the audit log screen (#180 AC4, migration 0110). Entity = the
   * `tenant` (the screen spans every branch), branch = null. One entry per page load. Metadata:
   * the filters used (ids, an action name, dates) and whether a later page was asked for; never a
   * figure, a name or what the entries shown say. Not restricted: it carries no figure of a
   * restricted family, and only the owner may view the audit log anyway.
   */
  "audit_log.viewed",
  // Leave decisions (#105, migration 0113). Entity = the `leave_request_part`, branch = the part's
  // branch (so a manager of another branch never reads it). Metadata: the decision, dates, ids and
  // counts; never the reason, the decision's note or a time of day. Not restricted.
  /** The owner or a branch manager approved or declined one branch's part of a leave request (#105 AC6). */
  "leave.decided",
  // Staff password reset (#179, migration 0114, ADR 0004 §9). Entity = the `app_user` when the
  // email matched a login, else none; branch = null (a login is tenant-level). Metadata: an
  // outcome code or a count; never the email, its HMAC, the token or the password. Not restricted.
  /**
   * Someone asked for a password reset link on the sign-in page (#179 AC1). Actor = `anonymous`.
   * Metadata: `outcome` (PASSWORD_RESET_REQUEST_OUTCOMES: queued, unknown_account, not_active,
   * throttled); the page answered the same way for all of them.
   */
  "auth.password_reset_requested",
  /**
   * A staff member set a new password with a reset link (#179 AC2): every session of the login
   * was ended. Actor = the user (no session yet); entity = the `app_user`. Metadata:
   * `devicesSignedOut`, the number of sessions ended (the generic sanitiser drops any key naming
   * a session).
   */
  "auth.password_reset",
  // Substitutes (#106, migration 0115). Entity = the `class_session`, branch = the session's
  // branch (so a manager of the substitute's own branch never reads it, AC4). One entry per
  // assignment, change or removal, next to its `schedule_change` row of kind `substitute`.
  // Metadata: ids, the session's UTC start, the leave part when the session was on the
  // needs-substitute list, flags; never a name, a level, another branch or free text. Not restricted.
  /** The owner or a branch manager assigned a substitute to a session, or replaced one (#106 AC2, AC5). */
  "substitute.assigned",
  /** The owner or a branch manager removed a session's substitute (#106 AC3, AC5). */
  "substitute.removed",
  // Class test sheets (#173, migration 0116). Entity = the `class_assessment` (the sheet), branch =
  // the class's. Metadata: ids, the kind, the day, the top of the scale, changed field names and
  // counts; never a score, a level, a comment, the scale's label or a student id (results of
  // minors stay on their rows). Not restricted.
  /** A teacher of the class, a branch manager or the owner added a test sheet to a class (#173 AC1). */
  "class_assessment.created",
  /** The sheet's kind, day or scale changed (every result follows it). */
  "class_assessment.updated",
  /** A sheet without results was deleted. */
  "class_assessment.deleted",
  /** Results of a sheet were saved: one entry per save, with counts of added, changed and removed results (#173 AC1). */
  "class_assessment.results_saved",
  // Closure re-plan (#102, migration 0117). One summary entry per confirmed batch, next to the
  // per-session class_session.cancelled / .added / .moved entries (and their schedule_change rows)
  // it wrote. Entity = the `holiday` (for a restore: the removed or changed closure's id), branch =
  // the closure's branch (null = center-wide). Metadata: dates, scope and counts only. Not restricted.
  /** Sessions on the days of a new or extended closure were cancelled and replaced at the end (#102 AC2). */
  "holiday.sessions_replanned",
  /** Sessions cancelled for a closure that was removed or shortened were put back on their day (#102 AC4). */
  "holiday.sessions_restored",
  /**
   * A planner cleared the "needs fixing" flag of a session the re-plan created or put back with a
   * clash (#102 AC3), after a fresh clash check. Entity = the `class_session`, branch = its branch.
   */
  "class_session.flag_cleared",
  // Staff user administration (#77, migration 0118, ADR 0004 §10). Entity = the `app_user`,
  // branch = null (a login is tenant-level). Metadata: roles, branch ids, statuses, changed field
  // names and counts; never the email, the name, the token or the password. Not restricted (only
  // the owner manages users, and the entries carry no figure).
  /** The owner added a staff login as `invited`; its invitation email was filed (#77 AC1). */
  "user.invited",
  /** The owner sent an invited login a new invitation; the previous link ended (#77). */
  "user.invitation_resent",
  /**
   * An invited staff member set their password with the invitation link; the login is `active`.
   * Actor = the user (no session yet), as `auth.password_reset`.
   */
  "user.invitation_accepted",
  /** The owner changed a login's full name or email (names of the fields only). */
  "user.updated",
  /** The owner changed a login's role (#77 AC3): old and new role. */
  "user.role_changed",
  /** The owner changed a login's branches (#77 AC3): old and new branch ids. */
  "user.branches_changed",
  /** The owner deactivated a login (#77 AC4): its sessions ended, its live invitation link ended. */
  "user.deactivated",
  /** The owner let a deactivated login back in: it is `invited` again and a new invitation was filed. */
  "user.reactivated",
  /**
   * A student moved to another class of the same course (#144, migration 0120): the old roster
   * row left the day before `movedOn`, a new one joined on it. Entity = the new `class_enrolment`;
   * branch = the classes' branch. Not restricted (no figure).
   */
  "class.student_moved",
  // Active-student usage counts (#182, migration 0121). Entity = null (a month of the center),
  // branch = null. Written by the usage job as the `system` actor. Metadata: the month, what started
  // the run and how many branch rows changed; never a count (the figures live in
  // active_student_count, which only the owner reads). Not restricted.
  /**
   * A month's active-student counts were recalculated and a stored count of a month that had
   * already ended changed, or a recalculation was requested by hand (platform script).
   */
  "usage.recalculated",
  /**
   * Waiting lists (#145, migration 0122). Entity = the `waiting_list_entry`; branch = the class's
   * branch. Ids, statuses and counts only; never names or the note. Not restricted (no figure).
   * - `added`: a student (a lead or an enrolled student) put on a planned class's waiting list.
   * - `withdrawn`: taken off the list (the entry stays, status `withdrawn`).
   * - `offered`: marked as offered enrolment (with the opening, or by hand); `offer_cleared` undoes it.
   * - `placed`: the student was put on the class roster (#39 add or #144 move), so the entry is `placed`.
   */
  "waiting_list.added",
  "waiting_list.withdrawn",
  "waiting_list.offered",
  "waiting_list.offer_cleared",
  "waiting_list.placed",
  /**
   * A manager confirmed a planned class's start date, teacher and room and its sessions were
   * generated (#145 AC3). Entity = the `class`. Not restricted.
   */
  "class.opening_confirmed",
  /**
   * A manager confirmed a class's next-level proposal (#146, migration 0125). Entity = the new
   * (next-level) `class`; branch = its branch. Written when the class is created from the proposal
   * (`created: true`) and when more students are confirmed for it later (`created: false`). Ids
   * and counts only. Not restricted: the renewals it opened have their own `renewal.created`
   * entries (tuition family).
   */
  "class.next_level_confirmed",
  /**
   * The owner saved a new revision of a message template override (#130 AC2, migration 0143): a
   * new wording, a new Zalo template id, or both. Entity = the new `message_template` row; no
   * branch (center-wide). Metadata: type, channel, revision and what changed; never the text.
   * Not restricted (product copy, no figures).
   */
  "message_template.saved",
  /**
   * The owner went back to the built-in text of a message type and channel (#130, migration
   * 0143): the active override was switched off. Entity = that `message_template` row. Metadata:
   * type, channel and the revision switched off. Not restricted.
   */
  "message_template.reset",
  /**
   * The owner or a branch manager approved a message waiting for approval (#130 AC4, migration
   * 0143): the row went back to `queued` (approval_decision = approved) and the worker sends it
   * without asking again. Entity = the `message`, branch = its branch. Metadata: whether it was
   * part of "approve all". Never the recipient, text or message type (ADR 0011 §8a point 4), so
   * not restricted.
   */
  "message.approved",
  /**
   * The owner or a branch manager discarded a message waiting for approval (#130 AC4, migration
   * 0143): the row is `cancelled` (approval_decision = discarded); nothing is sent. Same entity,
   * branch and metadata rules as `message.approved`. Not restricted.
   */
  "message.discarded",
  // Placement tests (#165, migration 0147). Entity = the `placement_test`, branch = its branch.
  // Metadata: ids, UTC instants, the lead's stage move, changed field names; never a score, a
  // level, a comment, the scale's label, a name or free text (results of minors stay on their
  // rows). Not restricted. The booking itself also writes room_booking.created / .cancelled.
  /** Owner, branch manager or sales booked a lead into a room for a placement test (#165 AC1). */
  "placement_test.booked",
  /** A placement test without a result was cancelled (its booking was cancelled; the row stays). */
  "placement_test.cancelled",
  /** A placement test's result was entered or changed (#165 AC2; the assigned teacher too, AC3). */
  "placement_test.result_saved",
  /** A placement test's result was removed (by who may change it). */
  "placement_test.result_removed",
  // Vouchers and gifts (#148, migration 0148). Entity = the `voucher` / `enrolment_gift`, branch =
  // its branch. Metadata: the value, dates, limits, counts and ids; never the code (a usable
  // discount) nor a gift's description (free text). Restricted as `tuition`: the voucher and gift
  // readers (owner, branch manager, accountant and sales of the branch) are exactly the tuition
  // readers. Applying a voucher is part of `enrolment.created` (its `voucherIds`).
  /** The owner created a voucher code (#148 AC1; a batch writes one entry per code). */
  "voucher.created",
  /** The owner changed a voucher's expiry date, usage limit or status (metadata: changed field names, the values after). */
  "voucher.updated",
  /** The owner withdrew an active voucher (it stays for history; it can no longer be used). */
  "voucher.withdrawn",
  /** The owner deleted a voucher that was never used. */
  "voucher.deleted",
  /** A gift was recorded on an enrolment (#148 AC3). */
  "enrolment_gift.recorded",
  /** A gift was marked as handed over (final). */
  "enrolment_gift.given",
  /** A gift not yet handed over was removed (owner or branch manager). */
  "enrolment_gift.removed",
  // Referrals (#149, migration 0149). Entity = the `referral`, branch = its branch (the referred
  // student's). Metadata: ids, the reward kind and value; never a name, phone or the voucher code.
  // Restricted as `tuition`: the referral readers (owner, branch manager, accountant and sales of the
  // branch) are exactly the tuition readers.
  /** Staff recorded who referred a lead (#149 AC1). */
  "referral.recorded",
  /** Staff corrected the referring guardian of a referral not yet rewarded. */
  "referral.guardian_changed",
  /** The owner or a branch manager removed a referral not yet rewarded (recorded by mistake). */
  "referral.removed",
  /**
   * The referred student's first payment rewarded the referral (#149 AC2). Actor = system (the
   * reward job); metadata: reward kind and value, the voucher and the follow-up task created.
   */
  "referral.rewarded",
  /** The referral list was shown (#149 AC3). Counts only. */
  "referral.list_viewed",
  // Manual discounts (#147, migration 0151). Entity = the `discount_request`, branch = its branch.
  // Metadata: ids and amounts; never the reason or the decision note (free text about a family).
  // Restricted as `discount` (owner, branch managers and accountants of the branch): sales read
  // only the requests on their own enrolments, so the audit entries are not theirs.
  /** A manual discount was proposed on an enrolment (#147 AC1). */
  "discount_request.proposed",
  /** The request was approved, possibly for less (#147 AC2); a new price revision was written. */
  "discount_request.approved",
  /** The request was declined with a note (#147 AC2). */
  "discount_request.declined",
  /** The proposer or the owner withdrew the request while it was pending. */
  "discount_request.withdrawn",
  /**
   * The database closed a waiting request because its enrolment ended (#489, migration 0158).
   * Written by the service that ended the enrolment (refund, transfer, branch move) through
   * `auditClosedDiscountRequests` (src/features/manual-discounts), actor = that user.
   */
  "discount_request.closed",
  /**
   * Data export (#181, migration 0152, ADR 0018). Entity = the `data_export`; no branch (the
   * export covers the center). Not restricted: the metadata holds counts and sizes only, and only
   * the owner reads exports anyway.
   * - `requested`: the owner asked for an export (Settings → Data export). Actor = the owner.
   * - `completed`: the job stored the ZIP and filed the email. Actor = `system`.
   * - `failed`: the job gave up (error code). Actor = `system`.
   * - `downloaded`: the owner downloaded the ZIP. Actor = the owner.
   */
  "data_export.requested",
  "data_export.completed",
  "data_export.failed",
  "data_export.downloaded",
  /**
   * Merging duplicate records (#171, migration 0153). Written by the merge service in the
   * transaction that called app_merge_students() / app_merge_parents(), so both ids stay in the
   * log: entity = the kept record, metadata = the merge id, the merged record's id and the names of
   * the fields whose value was taken from it (never values). Not restricted: no money and no
   * free text. Branch = the students' branch (student merges); none for parent merges.
   */
  "student.merged",
  "guardian.merged",
  /**
   * Consent for a scope was withdrawn after the first answer (#175, migration 0154): by a parent
   * or an adult student on the portal settings page, or by staff with a note. Entity = the
   * `student`; metadata: scope, source, the guardian's id (null for the student themselves or a
   * staff row without a parent), `selfDecided`, `explained` (staff wrote a note) and, for the portal scope, whether the
   * account still sees any child. Never the note. A first answer on the consent screen (#45) and
   * every grant stay `consent.recorded`.
   */
  "consent.withdrawn",
  // Pay and commission report, per-person breakdown (#414, migration 0157). Written when the page
  // shows a "Theo giáo viên" / "Theo tư vấn viên" panel: one entry per section shown and per branch
  // of the report (entity = the branch, branch = it), like the report exports. Metadata: the month
  // range, how many people the panel ranked and how many branches. Never amounts, names or ids of
  // people. Restricted as the section's family, so the HR entries (pay only) are read by the pay
  // readers of the branch and a commission entry never by HR.
  /** Staff loaded the per-teacher pay breakdown of Reports → Pay and commission (#414). Restricted as `pay`. */
  "pay_report.people_viewed",
  /** Staff loaded the per-salesperson commission breakdown of Reports → Pay and commission (#414). Restricted as `commission`. */
  "commission_report.people_viewed",
  /**
   * A signed-in user reached the limit of heavy requests of one class (HTTP 429; #575, ADR 0021,
   * migration 0170). Written for the first refusal of a window only. Entity = the user's own login;
   * for a family (receipt PDFs, #591) actor = `anonymous` and entity = the `portal_account`.
   */
  "request.rate_limited",
  /**
   * The owner's own student fields (#172, 0178, ADR 0025). Entity = the `custom_field_definition`,
   * no branch. Metadata: type, flags, counts and names of changed settings; never a label, an
   * option's text or a student's value.
   */
  "student_field.created",
  "student_field.updated",
  /** The field was removed: hidden everywhere, its values kept. */
  "student_field.archived",
  /** A removed field was put back, with its values. */
  "student_field.restored",
  // Messages parents send to the center's Zalo account (#135, migration 0186, ADR 0028). Never the
  // text, the sender's Zalo id or a name. Receiving a message is not audited: the row is the record.
  /** The owner opened the list of unmatched incoming messages (no entity). */
  "inbound_message.list_viewed",
  /** Staff set the status of an incoming message. Entity = the `inbound_message`. */
  "inbound_message.reviewed",
  /** A parent's Zalo user was linked (#137; the staging simulator). Entity = the `guardian`. */
  "guardian.channel_linked",
  // Linking families to Zalo (#137, migration 0187, ADR 0029 §9). Never a code, a phone or a Zalo id.
  /** Staff removed a parent's Zalo links. Entity = the `guardian`. */
  "guardian.channel_unlinked",
  /** Staff made a link code (QR code) for a parent. Entity = the `guardian`. */
  "guardian.link_code_created",
  // The review queue of parents' messages (#134, migration 0191, ADR 0030 §8). Never the text, the note, the reason or a name.
  // Recording is `absence.recorded`; a handled ordinary message is `inbound_message.reviewed`.
  /** Staff opened the queue (no entity). */
  "absence_review.list_viewed",
  /** Staff opened an item with a parent's messages. Entity = the `absence_conversation`, or the `guardian` for ordinary messages. */
  "absence_review.viewed",
  /** Staff closed a conversation without an absence. Entity = the `absence_conversation`. */
  "absence_review.dismissed",
  /**
   * The operator connected another Official Account for the center (`pnpm zalo:connect --change-account`,
   * migration 0192): written on every change, also when no parent was linked. Entity = `tenant`, no branch.
   * Next to it, each parent whose link ended has a `guardian.channel_unlinked` entry.
   */
  "message_channel.account_changed",
  // Platform support access (#185, migration 0194, ADR 0027 §8). Entity = the `support_access`. Written only by the
  // database functions of 0194. Never the written reason. The owner's alone (category `support`).
  /** Support asked for access. */
  "support.requested",
  /** Support took the request back, or the support account was closed before the visit was opened. */
  "support.withdrawn",
  /** The owner approved the request. */
  "support.approved",
  /** The owner declined the request. */
  "support.declined",
  /** The owner took the approval back before the visit was opened. */
  "support.approval_cancelled",
  /** The visit started. */
  "support.opened",
  /** Support opened a screen; one entry per load. */
  "support.viewed",
  /** Support tried to use a visit that was over, or a screen that does not exist. */
  "support.refused",
  /** The visit ended before its time. Running out of time writes no entry. */
  "support.ended",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * `message.send_resolved` outcomes: `sent`, or the channel's error code (QueueChannelError in
 * src/lib/messaging/queue/channels.ts; deliver.ts checks the two stay in step).
 */
export const MESSAGE_SEND_RESOLVED_OUTCOMES = ["sent", "invalid_phone", "fake_phone_refused", "send_failed", "rejected"] as const;
export type MessageSendResolvedOutcome = (typeof MESSAGE_SEND_RESOLVED_OUTCOMES)[number];

/** `message.viewed` sources (#131): the message log, or the student profile's Messages section. */
export const MESSAGE_VIEW_SOURCES = ["log", "student_profile"] as const;
export type MessageViewSource = (typeof MESSAGE_VIEW_SOURCES)[number];

/**
 * Restricted families of ADR 0006 §2 (roles.md): tuition (prices, fees, payments), teacher pay
 * and sales commission; support access (migration 0194: the owner only); promotions (migration 0079: owner only, because a promotion's entry
 * has no branch and a draft's value is not for sales); and manual discount requests (migration
 * 0151: owner, branch manager and accountant, because sales read only their own enrolments' requests). An audit entry whose metadata carries a
 * figure of a family is readable only by the roles that read that family (issue #227).
 */
export const AUDIT_RESTRICTED_CATEGORIES = ["tuition", "pay", "commission", "promotion", "discount", "support"] as const;

export type AuditRestrictedCategory = (typeof AUDIT_RESTRICTED_CATEGORIES)[number];

/**
 * Audit actions whose metadata carries restricted figures, with their family. The database has
 * the same list in app_audit_action_category() (migration 0034), and the RESTRICTIVE policy
 * audit_log_restricted_read lets only the family's readers see these entries: tuition = owner,
 * branch manager, accountant and sales of the entry's branch (any branch of theirs for an entry
 * without a branch); never teacher, HR, portal, anonymous or system contexts.
 * tests/db/audit-restricted.test.ts fails until both lists agree, and
 * src/lib/audit/actions.test.ts fails when an action's metadata has a money key (`...Vnd`)
 * but the action is not listed here. Adding an action here needs a migration (architect).
 * Commission (migration 0057): owner, branch manager and accountant of the entry's branch.
 * Promotion (migration 0079): the owner only (entries carry a promotion's value and have no branch).
 * Discount (migration 0151): owner, branch manager and accountant of the entry's branch (the
 * readers of every discount request there; sales read only their own enrolments' requests).
 */
export const AUDIT_RESTRICTED_ACTIONS = {
  "course.fee_changed": "tuition",
  "enrolment.created": "tuition",
  "payment.recorded": "tuition",
  "payment.voided": "tuition",
  "payment_schedule.changed": "tuition",
  "receipt.downloaded": "tuition",
  "ledger.exported": "tuition",
  "finance_report.exported": "tuition",
  "registration_form.printed": "tuition",
  "refund.requested": "tuition",
  "refund.approved": "tuition",
  "refund.rejected": "tuition",
  "enrolment.transferred": "tuition",
  "follow_up_task.created": "tuition",
  "follow_up_task.updated": "tuition",
  "follow_up_task.closed": "tuition",
  "follow_up_task.escalated": "tuition",
  "enrolment.overdue_override": "tuition",
  "commission_rule.created": "commission",
  "commission_rule.ended": "commission",
  "commission_rule.deleted": "commission",
  // Renewals (migration 0068): the tuition readers are exactly the renewal readers.
  "renewal_rule.saved": "tuition",
  "renewal_rule.deleted": "tuition",
  "renewal.list_viewed": "tuition",
  "renewal.created": "tuition",
  "renewal.renewed": "tuition",
  "renewal.marked_lost": "tuition",
  "renewal.reopened": "tuition",
  "renewal.closed": "tuition",
  "renewal.contacted": "tuition",
  "renewal.updated": "tuition",
  "renewal.reminder_previewed": "tuition",
  "commission_statement.built": "commission",
  "commission_statement.discarded": "commission",
  "commission_statement.approved": "commission",
  "commission_statement.exported": "commission",
  // Sales targets (migration 0075): the commission readers of the branch.
  "sales_target.set": "commission",
  "sales_target.cleared": "commission",
  // Students report (migration 0077): the same readers as renewals.
  "student_report.list_viewed": "tuition",
  "student_report.exported": "tuition",
  // Promotions (migration 0079): the owner only.
  "promotion.created": "promotion",
  "promotion.updated": "promotion",
  "promotion.activated": "promotion",
  "promotion.withdrawn": "promotion",
  "promotion.deleted": "promotion",
  // Make-up credits (migration 0082): the tuition readers are exactly the credit readers.
  "makeup_credit.created": "tuition",
  "makeup_credit.withheld": "tuition",
  "makeup_credit.granted": "tuition",
  "makeup_credit.expired": "tuition",
  "makeup_credit.cancelled": "tuition",
  // Make-up scheduling (migration 0132): the same readers.
  "makeup_credit.scheduled": "tuition",
  "makeup_credit.unscheduled": "tuition",
  "makeup_credit.used": "tuition",
  "makeup_credit.released": "tuition",
  // Teacher pay rates (migration 0089): the pay readers of the rate's branch.
  "pay_rate.created": "pay",
  "pay_rate.changed": "pay",
  "pay_rate.deleted": "pay",
  // Payroll periods and pay statements (migration 0093): the pay readers (statements: of the
  // statement's branch; periods have no branch).
  "payroll_period.created": "pay",
  "payroll_period.status_changed": "pay",
  "payroll_period.deleted": "pay",
  "pay_statement.built": "pay",
  "pay_statement.rebuilt": "pay",
  "pay_statement.discarded": "pay",
  // Pay statement review, approval and export (migration 0097): the pay readers of the
  // statement's branch.
  "pay_statement.approved": "pay",
  "pay_statement.adjustment_added": "pay",
  "pay_statement.adjustment_removed": "pay",
  "pay_statement.exported": "pay",
  // Pay and commission report exports (migration 0099): each section's own family.
  "pay_report.exported": "pay",
  "commission_report.exported": "commission",
  // Per-person breakdown of the same report (migration 0157): each section's own family.
  "pay_report.people_viewed": "pay",
  "commission_report.people_viewed": "commission",
  // Vouchers and gifts (migration 0148): the voucher and gift readers are the tuition readers.
  "voucher.created": "tuition",
  "voucher.updated": "tuition",
  "voucher.withdrawn": "tuition",
  "voucher.deleted": "tuition",
  "enrolment_gift.recorded": "tuition",
  "enrolment_gift.given": "tuition",
  "enrolment_gift.removed": "tuition",
  // Referrals (migration 0149): the referral readers are the tuition readers.
  "referral.recorded": "tuition",
  "referral.guardian_changed": "tuition",
  "referral.removed": "tuition",
  "referral.rewarded": "tuition",
  "referral.list_viewed": "tuition",
  // Manual discounts (migration 0151): the discount family.
  "discount_request.proposed": "discount",
  "discount_request.approved": "discount",
  "discount_request.declined": "discount",
  "discount_request.withdrawn": "discount",
  "discount_request.closed": "discount",
  // Platform support access (migration 0194): the owner only.
  "support.requested": "support",
  "support.withdrawn": "support",
  "support.approved": "support",
  "support.declined": "support",
  "support.approval_cancelled": "support",
  "support.opened": "support",
  "support.viewed": "support",
  "support.refused": "support",
  "support.ended": "support",
} as const satisfies Partial<Record<AuditAction, AuditRestrictedCategory>>;

/** The restricted family of an audit action, or null when every staff role of the tenant reads it. */
export function auditActionCategory(action: AuditAction): AuditRestrictedCategory | null {
  return (AUDIT_RESTRICTED_ACTIONS as Partial<Record<AuditAction, AuditRestrictedCategory>>)[action] ?? null;
}

/**
 * What an entry is about (`audit_log.entity_type`). Table names for stored records; add a
 * table here when its slice first audits it.
 */
export const AUDIT_ENTITY_TYPES = [
  "tenant",
  "branch",
  "app_user",
  "user_branch",
  "tenant_setting",
  "message_setting",
  "message_template",
  "data_export",
  "session",
  "import_job",
  "portal_account",
  "student",
  "course",
  "room",
  "holiday",
  "teacher",
  "class",
  "class_session",
  "class_enrolment",
  "attendance",
  "guardian",
  "enrolment",
  "absence_report",
  "syllabus",
  "lesson_report",
  "payment",
  "receipt",
  "message",
  "refund",
  "transfer",
  "pause",
  "follow_up_task",
  "commission_rule",
  "renewal",
  "renewal_rule",
  "commission_statement",
  "sales_target",
  "promotion",
  "makeup_credit",
  "pay_rate",
  "room_booking",
  "payroll_period",
  "pay_statement",
  "leave_request",
  "leave_request_part",
  "class_assessment",
  "waiting_list_entry",
  "placement_test",
  "voucher",
  "enrolment_gift",
  "referral",
  "discount_request",
  "custom_field_definition",
  "inbound_message",
  "absence_conversation",
  "support_access",
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/**
 * Student fields an import may fill on an existing student (`import.student_filled`
 * metadata.fields, issue #28 AC4): only fields that were empty are filled. Field names, never
 * values; `phone` is the student's own phone.
 */
export const IMPORT_FILLABLE_FIELDS = ["dateOfBirth", "school", "grade", "level", "learningGoal", "phone"] as const;

/**
 * What `import.student_filled` metadata.fields may name: the columns above, and `customFields` for any of the center's
 * own student fields (#172; which ones is in the import's undo data). Not part of IMPORT_FILLABLE_FIELDS: that list is
 * the student columns an import sets and an undo sets back to null.
 */
export const IMPORT_FILLED_AUDIT_FIELDS = [...IMPORT_FILLABLE_FIELDS, "customFields"] as const;

/** Contact fields a teacher import may fill when empty (`import.teacher_linked` metadata.fields, #177). */
export const IMPORT_TEACHER_FILLABLE_FIELDS = ["phone", "email"] as const;

export type ImportFillableField = (typeof IMPORT_FILLABLE_FIELDS)[number];

/**
 * Why a rule was overridden (defaults rows 22 and 24): an attendance correction after the
 * teacher's edit window (`attendance.corrected`), a lesson report correction
 * (`lesson_report.corrected`, #92 AC2), or a class filled past its maximum
 * (`class.student_added`). A code, never free text: the audit log holds no prose. The list is
 * TypeScript only (no migration to change it); labels come from the glossary (ux-content).
 */
export const OVERRIDE_REASON_CODES = [
  "entry_error",
  "late_report",
  "family_request",
  "manager_decision",
  "other",
] as const;

export type OverrideReasonCode = (typeof OVERRIDE_REASON_CODES)[number];

/**
 * Why an owner or branch manager saved a class despite teacher or student clashes
 * (`class.clash_overridden` metadata.reasonCode, issue #100 AC4). A code, never free text;
 * TypeScript only (no migration to change it); labels come from the glossary (ux-content).
 */
export const CLASH_OVERRIDE_REASON_CODES = ["teacher_agreed", "family_agreed", "temporary_arrangement", "manager_decision", "other"] as const;

export type ClashOverrideReasonCode = (typeof CLASH_OVERRIDE_REASON_CODES)[number];

/** Which clash kinds an override covers (`class.clash_overridden` metadata.kinds; #100). */
export const OVERRIDABLE_CLASH_KINDS = ["teacher", "student"] as const;

/** What the override was given with (`class.clash_overridden` metadata.via; TypeScript only, later stories add values). */
export const CLASH_OVERRIDE_VIA = ["class_created", "class_updated", "trial_booked", "session_moved", "session_added", "substitute_assigned", "session_flag_cleared", "student_moved", "roster_added", "opening_confirmed", "next_level_confirmed", "makeup_scheduled"] as const;

/**
 * Why a session is flagged for fixing by hand after a closure re-plan (#102 AC3; audit metadata
 * `problems`): a clash kind of #100's check, or the class's room or teacher could not be given.
 */
export const SESSION_FLAG_PROBLEMS = ["teacher", "teacher_unavailable", "room", "student", "closed_day", "capacity", "no_room", "no_teacher"] as const;
export type SessionFlagProblem = (typeof SESSION_FLAG_PROBLEMS)[number];

/** `class_session.added` metadata.kind (#101): a one-off extra session, or the replacement of a cancelled one. */
export const SESSION_ADDED_KINDS = ["one_off", "replacement"] as const;

/**
 * What happened to the family's confirmation when a trial was booked (`trial.booked`
 * metadata.confirmation, #154 AC3): `queued` (a trial_confirmation request was filed; the worker
 * still applies the message settings and quiet hours), `no_consent` (no recorded `messages`
 * consent for the student: nothing filed), `not_sent` (staff chose not to send). TypeScript only.
 */
export const TRIAL_CONFIRMATION_OUTCOMES = ["queued", "no_consent", "not_sent"] as const;

export type TrialConfirmationOutcome = (typeof TRIAL_CONFIRMATION_OUTCOMES)[number];

/**
 * Why a trial place went without anybody cancelling the trial itself (`trial.cancelled`
 * metadata.cause, #399): its lesson was moved to another day or cancelled, or the class's timetable
 * or start date changed. Absent: cancelled by hand (#154). TypeScript only.
 */
export const TRIAL_RELEASE_CAUSES = ["session_moved", "session_cancelled", "class_rescheduled"] as const;
export type TrialReleaseCause = (typeof TRIAL_RELEASE_CAUSES)[number];

/**
 * Why an agreed price differs from the course fee (`enrolment.created` metadata.reasonCode,
 * issue #34 AC3, defaults row 21). A code, never free text; TypeScript only (no migration to
 * change it); labels come from the glossary (ux-content).
 */
export const PRICE_OVERRIDE_REASON_CODES = ["agreed_discount", "entry_error", "manager_decision", "other"] as const;

export type PriceOverrideReasonCode = (typeof PRICE_OVERRIDE_REASON_CODES)[number];

/**
 * Why an owner or branch manager enrolled a student despite overdue tuition
 * (`enrolment.overdue_override` metadata.reasonCode, issue #120 AC2, defaults row 143). A code,
 * never free text (the audit sanitiser keeps no free text); TypeScript only. The database guard
 * requires a reasonCode key on the entry, not a particular value. Labels: glossary (ux-content).
 */
export const OVERDUE_OVERRIDE_REASON_CODES = ["payment_promised", "paid_not_recorded", "manager_decision", "other"] as const;

export type OverdueOverrideReasonCode = (typeof OVERDUE_OVERRIDE_REASON_CODES)[number];

/**
 * Promotion fields a `promotion.updated` entry may name (#110, migration 0079): which terms
 * changed, never the name's text. `value` = the percent or the amount; `courses` and `branches` =
 * the promotion's course and branch rows (or "all courses").
 */
/** voucher.updated (#148, migration 0148): the fields the owner may change after creation. */
export const VOUCHER_AUDIT_FIELDS = ["expiresOn", "usageLimit", "status"] as const;

export const PROMOTION_AUDIT_FIELDS = [
  "name",
  "kind",
  "discountType",
  "value",
  "courses",
  "branches",
  "validFrom",
  "validTo",
  "combinable",
  "usageLimit",
  "renewalWindowDays",
] as const;

export type PromotionAuditField = (typeof PROMOTION_AUDIT_FIELDS)[number];

/**
 * Course fields named in `course.updated` metadata.fields (issue #29). `branches` = the set of
 * branches where the course is offered changed; `status` covers deactivation. Names only.
 */
export const COURSE_AUDIT_FIELDS = [
  "name",
  "level",
  "billingUnit",
  "sessionCount",
  "monthCount",
  "sessionMinutes",
  "branches",
  "status",
] as const;

export type CourseAuditField = (typeof COURSE_AUDIT_FIELDS)[number];

/**
 * Lesson report fields named in `lesson_report.saved` and `lesson_report.corrected`
 * metadata.fields (issue #92), as the camelCase columns of `lesson_report`, plus "exercises"
 * (issue #93: any exercise of the report added, removed or changed, including its due date).
 * Names only: the topic, content, carry-over, materials, teacher note and exercise texts are
 * never logged.
 */
export const LESSON_REPORT_AUDIT_FIELDS = [
  "syllabusLessonId",
  "coverage",
  "topic",
  "coveredContent",
  "carryOver",
  "materials",
  "teacherNote",
  "aiAssisted",
  "exercises",
] as const;

export type LessonReportAuditField = (typeof LESSON_REPORT_AUDIT_FIELDS)[number];

/** Student fields named in `student.updated` metadata.fields (issue #33). Names only. */
export const STUDENT_AUDIT_FIELDS = [
  "fullName",
  "dateOfBirth",
  "school",
  "grade",
  "level",
  "learningGoal",
  "leadSource",
  "phone",
  "messageRecipient",
  "status",
  /** Leaving fields: names only, the note text is never stored. */
  "leavingReason",
  "leavingNote",
  /** Any of the center's own fields (#172); which ones: metadata.customFieldIds. */
  "customFields",
] as const;

export type StudentAuditField = (typeof STUDENT_AUDIT_FIELDS)[number];

/** Settings named in `student_field.updated` metadata.fields (#172). Names only. */
export const STUDENT_FIELD_AUDIT_FIELDS = ["label", "options", "required", "visibleToTeachers", "visibleToHr", "sortOrder"] as const;

export type StudentFieldAuditField = (typeof STUDENT_FIELD_AUDIT_FIELDS)[number];

/** Guardian fields named in `guardian.updated` metadata.fields (issue #33). Names only. */
export const GUARDIAN_AUDIT_FIELDS = ["fullName", "phone", "email"] as const;

export type GuardianAuditField = (typeof GUARDIAN_AUDIT_FIELDS)[number];

/**
 * Fields of a student merge (#171, 0153): the keys of app_merge_students()'s p_choices and of
 * record_merge.fields_from_merged, in the database's snake_case. Each takes the kept record's value
 * unless chosen `merged`. `status` follows defaults row 74 ("enrolled" wins).
 */
export const STUDENT_MERGE_FIELDS = [
  "full_name",
  "date_of_birth",
  "school",
  "grade",
  "level",
  "learning_goal",
  "lead_source",
  "phone",
  "message_recipient",
  "portal_access",
  "custom_fields",
  "status",
] as const;

export type StudentMergeField = (typeof STUDENT_MERGE_FIELDS)[number];

/** Fields of a parent merge (#171, 0153); `phone` must be chosen explicitly (app_merge_parents). */
export const GUARDIAN_MERGE_FIELDS = ["full_name", "phone", "email"] as const;

export type GuardianMergeField = (typeof GUARDIAN_MERGE_FIELDS)[number];

/** Login fields `user.updated` may name (#77, 0118); role and branches have their own actions. */
export const USER_AUDIT_FIELDS = ["fullName", "email"] as const;

export type UserAuditField = (typeof USER_AUDIT_FIELDS)[number];

/**
 * Why a sign-in failed (`auth.sign_in_failed` metadata.reason and login_attempt.reason, whose
 * CHECK is generated from this list). Never the password itself. `account_disabled`: the account
 * is `disabled`; `account_not_active`: the account is still `invited` (issue #54, 0042). Both are
 * recorded only; the person signing in gets the same generic answer for every reason.
 */
export const SIGN_IN_FAILURE_REASONS = [
  "unknown_account",
  "wrong_password",
  "account_disabled",
  "rate_limited",
  "invalid_code",
  "code_expired",
  "account_not_active",
] as const;

export type SignInFailureReason = (typeof SIGN_IN_FAILURE_REASONS)[number];

/**
 * Portal sign-in failures (`portal.sign_in_failed` metadata.reason): the staff reasons plus the
 * portal outcomes of app_portal_open_account() (ADR 0010). Metadata only: login_attempt.reason
 * keeps SIGN_IN_FAILURE_REASONS (its CHECK), portal sign-in does not write login_attempt.
 */
export const PORTAL_SIGN_IN_FAILURE_REASONS = [
  ...SIGN_IN_FAILURE_REASONS,
  "not_eligible",
  "phone_conflict",
] as const;

export type PortalSignInFailureReason = (typeof PORTAL_SIGN_IN_FAILURE_REASONS)[number];

/**
 * How a person signed in (0004-auth): the same values as `session.auth_method`
 * (`AUTH_METHODS` in src/db/schema.ts is this list), so audit metadata and sessions agree.
 */
export const SIGN_IN_METHODS = ["password", "otp_sms", "otp_zalo", "portal_link"] as const;

export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/**
 * The audit actions that are a successful portal sign-in (code or signed link). The owner
 * overview's portal sign-ins figure (#158) counts them per month; the partial index
 * `audit_log_tenant_portal_sign_in_idx` (migration 0156) is defined on exactly this list, so a
 * query must name the same values for the index to apply.
 *
 * Retention: any job that deletes audit entries keeps these two actions for at least 24 calendar months, the
 * running one included. The overview offers the last 12 months and shows each with the 12 months before it, and
 * the sign-in list (#514) opens for any of them. Deleted entries would read as "nobody signed in". Keeping them
 * for less time means moving the figure to its own table first.
 */
export const PORTAL_SIGN_IN_AUDIT_ACTIONS = ["portal.sign_in", "portal.link_sign_in"] as const satisfies readonly AuditAction[];

/** Why a support screen was refused (`support.refused` metadata.refusal, migration 0194). */
export const SUPPORT_REFUSALS = ["not_opened", "ended", "expired", "center_not_active", "unknown_view"] as const;

export type SupportRefusal = (typeof SUPPORT_REFUSALS)[number];
