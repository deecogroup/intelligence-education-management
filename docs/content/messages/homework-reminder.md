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
Trung tâm xin nhắc học viên {ten_hoc_vien} có bài tập về nhà của lớp {ten_lop}, hạn nộp ngày {han_nop}.
Xem bài tập: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học viên {ten_hoc_vien} có bài tập về nhà của lớp {ten_lop}, hạn nộp ngày {han_nop}. Xem tại: {lien_ket}
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. | Lớp A1-01 (Mẫu) |
| `{han_nop}` | date | 10 | Zalo, SMS | Homework due date. | 14/12/2026 |
| `{lien_ket}` | link | 100 | Zalo, SMS | Signed portal link created by the worker (ADR 0011 §5). In Zalo ZNS it becomes the button URL when the template is registered. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin nhắc học viên Lê Thu Hà (Mẫu) có bài tập về nhà của lớp Lớp A1-01 (Mẫu), hạn nộp ngày 14/12/2026.
Xem bài tập: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học viên Lê Thu Hà (Mẫu) có bài tập về nhà của lớp Lớp A1-01 (Mẫu), hạn nộp ngày 14/12/2026. Xem tại: https://mau-a.example.com/l/Xy7mau
```

## Length

- Zalo: 324 characters with every parameter at its maximum (limit 400); example 211.
- SMS: 264 characters, 4 segments with every parameter at its maximum (limit 4); example 153 characters, 3 segments.
