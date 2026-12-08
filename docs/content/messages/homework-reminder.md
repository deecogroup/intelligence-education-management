<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Nhắc bài tập về nhà

| | |
|---|---|
| Message type | `homework_reminder` |
| i18n name | `messageTemplates.types.homeworkReminder` |
| Sent when | Before the due date of homework that is not yet handed in (timing is a tenant setting). |
| Related record | `exercise` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin nhắc: học viên {ten_hoc_vien} có bài tập về nhà lớp {ten_lop}, hạn nộp ngày {han_nop}.
Nếu đã nộp, vui lòng bỏ qua tin nhắn này.
Xem bài tập: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học viên {ten_hoc_vien} có bài tập về nhà lớp {ten_lop}, hạn nộp ngày {han_nop}. Nếu đã nộp, vui lòng bỏ qua tin nhắn này.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{han_nop}` | date | 10 | Zalo, SMS | Homework due date. | 14/12/2026 |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin nhắc: học viên Lê Thu Hà (Mẫu) có bài tập về nhà lớp A1-01 (Mẫu), hạn nộp ngày 14/12/2026.
Nếu đã nộp, vui lòng bỏ qua tin nhắn này.
Xem bài tập: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học viên Lê Thu Hà (Mẫu) có bài tập về nhà lớp A1-01 (Mẫu), hạn nộp ngày 14/12/2026. Nếu đã nộp, vui lòng bỏ qua tin nhắn này.
```

## Length

- Zalo: 249 characters without the button line "Xem bài tập: {lien_ket}" with every parameter at its maximum (limit 400); example 198.
- SMS: 192 characters, 3 segments with every parameter at its maximum (limit 4); example 143 characters, 3 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
