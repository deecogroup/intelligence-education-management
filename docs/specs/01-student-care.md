# 1. Student care (priority 1)

**Purpose:** keep students and parents informed, help parents follow their child's study, and prompt renewals.
**Users:** teachers, care staff, front desk, parents and students (portal).

## Attendance

- Statuses: present, absent, late, excused. Excused = absent with a reason the center accepted; plain absent = no reason given.
- The teacher takes attendance on a phone in the web app and must confirm every student. Students already recorded as excused appear pre-marked; the teacher can change any status (e.g. to present if the student turns up).
- An absent notice goes to the chosen recipient (parent, student or both, set per student) for students absent without a report. No "absent" alert for a student already recorded as excused.

## Pre-announced absences

- Parents report through Zalo OA, an email flow or the portal; the system records the absence and updates the roster before class without staff entry. Phone calls or direct messages to staff are entered manually by staff.
- Quick-reply buttons and a short form (student, dates, reason) are the main way to report, in Zalo, email and the portal.
- A report can cover a date range.
- **AI follow-up:** for free-text reports, AI extracts student, dates/sessions and reason. If anything is missing it asks the parent for exactly that, offering buttons or the form. A parent with several children is asked which child if unclear. When complete, the absence is recorded and the parent gets one confirmation.
- **Fallback (assumption):** if the parent does not answer before class, or details are still unclear after two follow-ups, the report goes to a staff review queue, flagged on the roster.
- Every automatic record is logged with the original message and the conversation.
- A late report (after class started) still updates the roster and cancels any unsent alert.
- To verify: whether Zalo and email allow reading and replying to parents' messages this way.

## Syllabus, lesson reports and exercises

- Each course has a syllabus (lessons with content and planned exercises), imported and editable per course.
- Parents see the whole syllabus for their child's course with progress (done / next).
- After each session parents see: lesson topic, what was covered (vocabulary, grammar, skills), materials/links, exercises with due date, optional teacher note.
- **Teacher workflow (proposed):** the lesson report is pre-filled from the syllabus lesson; the teacher confirms or adjusts on the phone after class and confirms exercises. AI can turn a short teacher note into a parent-friendly summary for the teacher to approve.
- If a lesson runs behind, the teacher marks it partly covered and the rest carries over, keeping progress accurate.
- Exercises are the homework flow, linked to their session. First version: send and record; submission tracking later.
- One Zalo message per session after the report is saved, linking to the lesson in the portal (lesson + exercises together).
- Students who missed the session still get the report and exercises.
- Homework reminder before the due date.

## Parent and student portal

- Login: phone number + one-time code, no password. Links in Zalo messages sign the parent straight in.
- Parents see all linked children (child switcher). Older or adult students can log in to see their own information.
- Content: syllabus with progress, attendance and timetable (including make-up credits and schedule changes), lesson reports and exercises, payments with balance, receipts and upcoming instalments, the absence form. Scores and teacher comments once assessments exist.
- Read-only except the absence form. Each center can hide payment details from student accounts.
- Phone numbers from the import link parents to children automatically; an unmatched number gets no access until staff link it.

## Assessments

- Placement test (also used in lead stages), mid- and end-of-course tests, score, level, teacher comment per student. Entered by teachers (assumption).
- Open: which tests and scales the center uses.

## Make-up lessons

- An excused session creates a make-up credit linked to the enrolment and the missed session. Whether excused earns a credit, credit lifetime and maximum held are tenant settings. Plain absent earns none; a manager can grant one as an exception.
- Date ranges create one credit per missed session.
- Lifecycle: available → scheduled → used, or expired (an expired credit counts as a used session).
- Staff pick a make-up slot; the system suggests sessions of the same course and level at the student's branch with free capacity, ideally the same syllabus lesson. Or a separate make-up session with a free room and teacher.
- On the day the student appears on that roster tagged "make-up", counts toward capacity; attendance marks the credit used; the parent gets a confirmation and reminder.
- An unused credit does not reduce sessions left.
- First release: credits, expiry, staff-chosen slots. Later: smart suggestions and parent self-service.

## Renewals and payment reminders

- Renewal rule per course: reminder before the course ends (offering next course/level), or when sessions left run low.
- Message includes amount and any current offer (e.g. early renewal discount) and links to the portal; reminders stop when payment is recorded; staff get a follow-up list.

## Rules for all messages

- Message templates (ready-made Vietnamese, editable per center), log of everything sent with cost, sending mode per message type (automatic or staff approval), quiet hours (default 21:00–07:00; replies to a parent's own report are immediate; late-evening lesson reports go next morning), parent consent required.
- Zalo linking: match the phone number from import and invite the family to follow the OA; also a QR code or link at enrolment.

## Key screens

Phone attendance sheet with pre-marked excused students; phone lesson report with exercises; syllabus import and editing; manual absence entry; fallback review queue; make-up credits and scheduling; score and comment entry; message templates and log with sending-mode settings; renewal dashboard with message preview; portal (child switcher, syllabus progress, attendance, timetable, lessons and exercises, payments, scores, absence form).

## Open questions

Zalo OA availability and API limits; parents reporting absences via Zalo/email/portal with automatic follow-up; syllabus format and exercises per lesson; lesson report contents; homework submission; make-up policy (credit, lifetime, limit, fee); reminder timing and quiet hours; who pays message costs; feedback log or birthday messages; test types and scoring; students seeing payments.
