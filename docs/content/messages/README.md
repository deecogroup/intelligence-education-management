<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Message templates

Owner: `ux-content`. Built-in Vietnamese texts of the automatic messages (issue #82), one file per
message type. The owner reviews wording; a center can override a type and channel later
(template editor, week 4).

| Template | Message type | In the database |
|---|---|---|
| [Thông báo vắng mặt](absent-notice.md) | `absent_notice` | Yes |
| [Xác nhận báo vắng](absence-confirmation.md) | `absence_confirmation` | Yes |
| [Hỏi thêm về báo vắng](absence-follow-up.md) | `absence_follow_up` | Yes |
| [Thông báo báo cáo buổi học](lesson-report-ready.md) | `lesson_report_ready` | Yes |
| [Nhắc bài tập về nhà](homework-reminder.md) | `homework_reminder` | Yes |
| [Nhắc đóng học phí](payment-reminder.md) | `payment_reminder` | Yes |
| [Nhắc học phí quá hạn](overdue-reminder.md) | `overdue_reminder` | Yes |
| [Nhắc gia hạn](renewal-reminder.md) | `renewal_reminder` | Yes |
| [Xác nhận buổi học bù](makeup-confirmation.md) | `makeup_confirmation` | Yes |
| [Nhắc buổi học bù](makeup-reminder.md) | `makeup_reminder` | Yes |
| [Thay đổi lịch học](schedule-change.md) | `schedule_change` | Yes |
| [Chuyển lớp](class-change.md) | `class_change` | Yes |
| [Đề nghị xác nhận đồng ý](consent-request.md) | `consent_request` | Yes |
| [Xác nhận buổi học thử](trial-confirmation.md) | `trial_confirmation` | Yes |
| [Mời theo dõi Zalo](zalo-follow-invite.md) | `zalo_follow_invite` | Yes |
| [Báo cáo tuần](weekly-owner-summary.md) | `weekly_owner_summary` | No (draft, week 5) |

Written by hand, not generated: [one-time-code.md](one-time-code.md) (sign-in codes never go
through the queue, ADR 0011 §6) and [staff-emails.md](staff-emails.md) (staff invitation and password
reset emails of the email channel, #178; not family messages).

## One source

- The texts live in `src/lib/messaging/templates/catalog.ts`, the parameters in `src/lib/messaging/templates/params.ts`.
- `pnpm content:messages` writes these files and the `messageTemplates.greeting` and
  `messageTemplates.types` keys of `messages/vi.json`. `pnpm test` fails when they are out of date.
- `pnpm db:migrate` (also the Docker migrate step) runs the template sync
  (`scripts/db/message-templates.mts`) as the owner role with no tenant context: when a text
  changed it adds a new revision and switches the previous one off; it never edits a stored
  revision (ADR 0011). Going back to an earlier text re-activates that revision.
- To change a text: edit the catalog, run `pnpm content:messages`, open a PR for the owner's
  review. Deploying it changes the text for every center without its own override.

## Writing rules

- Terms from `../glossary.md`, tone from `../copy-guidelines.md`. One purpose per message, no
  advertising, no other student's data, no phone numbers.
- Parameters are `{snake_case}`: the database accepts only `[a-z][a-z0-9_]*` names, so the
  `{camelCase}` of the i18n files does not apply to stored templates. Every parameter is
  declared once in `params.ts` with its kind, maximum length and a fake example.
- Values are formatted by the worker with the shared formatters: dates `dd/MM/yyyy`, times
  `HH:mm`, money with `formatVnd()` (`1.500.000 ₫`, full amount, non-breaking space).
- Examples use generated, obviously fake data marked "Mẫu" and `example.com` links.

## Forms of address (Q10 default)

- Zalo texts to a guardian or student open with `{loi_chao}`: guardian "Kính gửi Quý phụ huynh,",
  student "Chào bạn," (i18n `messageTemplates.greeting`). A template row belongs to a
  type and channel, not to a recipient kind, so the rest of the text addresses nobody
  ("vui lòng ...") and names the student as "học viên {ten_hoc_vien}"; it reads right for both.
- The center refers to itself as "Trung tâm" and signs "Trân trọng, {ten_trung_tam}".
- SMS texts start with "{ten_trung_tam}:" (the sender name is not decided, defaults row 26) and
  have no greeting, to save a segment.
- The consent request goes to guardians only, so it opens with "Kính gửi Quý phụ huynh,".

## Open points

- **Absence confirmation, payment amount, renewal for courses sold by months:** decisions and
  questions for the owner in `docs/decisions/defaults.md` row 96 (details in the open points of
  each template).
- **`{loi_chao}` as the first line of a ZNS template** may not pass Zalo's review (a template
  that opens with a parameter instead of fixed text). Fallback: register one template per
  recipient kind (guardian, student) with the greeting written in, and let the worker pick the
  registered template by recipient kind. The SMS texts are not affected (no greeting).
- **No links in SMS:** a portal link `{lien_ket}` can be up to 200 characters (subdomain of up to
  63 plus a 43-character token), which does not fit in 4 UCS-2 segments with the rest of a
  text. SMS texts therefore point to the portal without a link; the Zalo texts keep it. A short
  link route (short host and code) would let SMS carry it again: a question for the Zalo/SMS
  story.
- **Cancelled sessions** have no message type yet (see the schedule change template).

## Channel limits (assumptions)

Checked by `src/lib/messaging/templates/catalog.test.ts` with every parameter at its maximum
length. Not re-checked against Zalo's live documentation (no web access when written);
confirm when the Zalo channel story registers the first template.

- **Zalo ZNS:** template text at most 400 characters; a text parameter at most
  30 characters (so names are capped at 30 and cut with "…"), a URL at most
  200. ZNS templates are transactional: no advertising, no promotion. When a
  template is registered, the line `<label>: {lien_ket}` becomes the call-to-action button (label
  at most 30 characters, URL checked against the URL limit, not counted in the text) and
  the Zalo template id goes on the center's override (`zalo_template_id`).
- **SMS:** text keeps Vietnamese diacritics (defaults row 26; #80 AC7), so it is sent as UCS-2:
  70 characters in one segment, 67 per segment when split. Built-in texts stay
  within 4 segments (268 characters) at maximum length; typical texts take 2 to 3.
  Unaccented text would fit 160/153 characters per segment (GSM-7) and cost about half, but reads
  poorly and makes names ambiguous; whether a provider requires it is still open (row 26).
