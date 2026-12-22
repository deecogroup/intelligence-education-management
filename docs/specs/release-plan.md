# Release plan – 6 weeks to pilot go-live

Scope: all seven modules in `docs/specs/`, production quality, for the pilot center's first branch. Unconfirmed rules use the defaults in `docs/decisions/defaults.md` as tenant settings.

## Weekly milestones (owner signs off each Friday on staging)

| Week | Milestone |
|---|---|
| 1 | Schema v1, tenancy, login and roles working on staging; design system and app shells; all stories written; import wizard started |
| 2 | Import of sample files; students, courses, enrolments; rooms, classes and generated sessions; teacher attendance on phone; portal login |
| 3 | Payments and receipts; lesson reports and exercises; Zalo messages via queue on staging (fake channel until OA access); clash checks and leave; promotions and price calculator |
| 4 | Overdue, refund, transfer and pause flows; AI absence follow-up; make-up credits and renewals; teacher pay; targets and commission; discount approval |
| 5 | Owner dashboard and alerts; finance reports; portal polish; full regression and security review. **Feature freeze Friday** |
| 6 | Real data migration (after hosting and legal decisions), restore test, acceptance testing with pilot staff, fixes only, go-live |

## Builder slices

A – Records & money · B – Student care & portal · C – Schedule & teachers · D – Growth & owner (see `CLAUDE.md`).

## Cut line if week 4 slips (cut from the top first)

0. Chart conversions of reports that already work (#322-#328, umbrella #321): presentation only, the tables stay usable, about half a builder day each (3.5 days in total, in slices A, C and D). Cut or defer these before anything else if time is short; new reports (#156-#160, #166, #182) still ship chart-first because building them that way costs little extra.
1. Owner alerts and weekly summary
2. Vouchers and gifts
3. Waiting lists and next-level proposal
4. AI lesson summaries
5. Commission statements (temporary monthly export instead)

Never cut: Excel import, student records, tuition and payments, attendance, lesson reports, portal, permissions and tenant isolation.

## Out of scope for the 6 weeks

Automatic lead capture from website/Facebook/Zalo; e-invoice connection; online classes; smart make-up suggestions and parent self-service; estimated profit with fixed costs; at-risk student flagging; homework submission tracking; on-screen contract signing.

## External dependencies (owner)

Zalo OA access and template approval; Excel samples and syllabi from each branch; legal check on minors' data; answers to the open questions in each module spec; hosting decision (`0001-hosting.md`).

## Release notes

### Schedule change messages (#139, follow-up #399 item 6)

Behind `FEATURE_SCHEDULE_MESSAGES` (`on` / `off`, default off). Read before switching it on for a center:

- **The first run messages the last 24 hours.** The `schedule.notices` job gathers every logged change newer than a day that was not yet gathered. Switching the flag on at a center that has been changing schedules therefore sends families one message about changes made in the previous 24 hours. Switch it on at a quiet time, or after the changes of that day are old news, and tell the center first.
- **Center templates that use the old time fields can fail.** The default `schedule_change` text uses `{gio}` and `{ngay}` (the session time; for a cancelled session the old time) and `{thay_doi}`. A center that edited its template to use the old or the new time unconditionally gets `value_missing` for a cancelled session (no new time) or an added one (no old time): that message fails instead of sending. Check the center's `schedule_change` template (Settings, message templates) before enabling, and restore the default text if it uses the old fields.
- The window (`messaging.schedule_change_window_minutes`, default 10) and horizon (`messaging.schedule_change_horizon_days`, default 60) are tenant settings; ADR 0011 §3f describes the job and its known limit.
