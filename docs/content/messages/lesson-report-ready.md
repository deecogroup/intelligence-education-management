<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Thông báo báo cáo buổi học

| | |
|---|---|
| Message type | `lesson_report_ready` |
| i18n name | `messageTemplates.types.lessonReportReady` |
| Sent when | A lesson report is saved and visible to the family. Not sent for a trial place (defaults row 420). |
| Related record | `lesson_report` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Báo cáo buổi học lớp {ten_lop} ngày {ngay} của học viên {ten_hoc_vien} đã có trên cổng thông tin.
Xem báo cáo buổi học: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Đã có báo cáo buổi học lớp {ten_lop} ngày {ngay} của học viên {ten_hoc_vien} trên cổng thông tin.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Báo cáo buổi học lớp A1-01 (Mẫu) ngày 10/12/2026 của học viên Lê Thu Hà (Mẫu) đã có trên cổng thông tin.
Xem báo cáo buổi học: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Đã có báo cáo buổi học lớp A1-01 (Mẫu) ngày 10/12/2026 của học viên Lê Thu Hà (Mẫu) trên cổng thông tin.
```

## Length

- Zalo: 207 characters without the button line "Xem báo cáo buổi học: {lien_ket}" with every parameter at its maximum (limit 400); example 156.
- SMS: 170 characters, 3 segments with every parameter at its maximum (limit 4); example 121 characters, 2 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
