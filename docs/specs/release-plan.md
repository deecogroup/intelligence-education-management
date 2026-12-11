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
