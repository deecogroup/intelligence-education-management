<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Thông báo báo cáo buổi học

| | |
|---|---|
| Message type | `lesson_report_ready` |
| i18n name | `messageTemplates.types.lessonReportReady` |
| Sent when | A lesson report is saved and visible to the family. |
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
{ten_trung_tam}: Đã có báo cáo buổi học lớp {ten_lop} ngày {ngay} của học viên {ten_hoc_vien}. Xem tại: {lien_ket}
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. | Lớp A1-01 (Mẫu) |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{lien_ket}` | link | 100 | Zalo, SMS | Signed portal link created by the worker (ADR 0011 §5). In Zalo ZNS it becomes the button URL when the template is registered. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Báo cáo buổi học lớp Lớp A1-01 (Mẫu) ngày 10/12/2026 của học viên Lê Thu Hà (Mẫu) đã có trên cổng thông tin.
Xem báo cáo buổi học: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Đã có báo cáo buổi học lớp Lớp A1-01 (Mẫu) ngày 10/12/2026 của học viên Lê Thu Hà (Mẫu). Xem tại: https://mau-a.example.com/l/Xy7mau
```

## Length

- Zalo: 330 characters with every parameter at its maximum (limit 400); example 217.
- SMS: 260 characters, 4 segments with every parameter at its maximum (limit 4); example 149 characters, 3 segments.
