<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Thông báo vắng mặt

| | |
|---|---|
| Message type | `absent_notice` |
| i18n name | `messageTemplates.types.absentNotice` |
| Sent when | Attendance saved with the student marked absent and no absence report for the session (attendance, #41 / #80). |
| Related record | `class_session` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin thông báo học viên {ten_hoc_vien} vắng mặt tại buổi học lớp {ten_lop} lúc {gio} ngày {ngay}.
Nếu thông tin chưa đúng, vui lòng liên hệ trung tâm.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học viên {ten_hoc_vien} vắng mặt tại buổi học lớp {ten_lop} lúc {gio} ngày {ngay}. Nếu thông tin chưa đúng, vui lòng liên hệ trung tâm.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{gio}` | time | 5 | Zalo, SMS | Session start time. | 18:00 |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin thông báo học viên Lê Thu Hà (Mẫu) vắng mặt tại buổi học lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026.
Nếu thông tin chưa đúng, vui lòng liên hệ trung tâm.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học viên Lê Thu Hà (Mẫu) vắng mặt tại buổi học lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026. Nếu thông tin chưa đúng, vui lòng liên hệ trung tâm.
```

## Length

- Zalo: 269 characters with every parameter at its maximum (limit 400); example 218.
- SMS: 208 characters, 4 segments with every parameter at its maximum (limit 4); example 159 characters, 3 segments.

## Open points

- No portal link: the portal does not show attendance yet (defaults row 93). Add `{lien_ket}` as a new revision when it does.
- Replies to this message arrive with inbound messages (week 4); until then the text asks the family to contact the center.
