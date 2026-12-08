<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Nhắc học phí quá hạn

| | |
|---|---|
| Message type | `overdue_reminder` |
| i18n name | `messageTemplates.types.overdueReminder` |
| Sent when | After a payment due date has passed with an amount still to pay (overdue rules are tenant settings). |
| Related record | `enrolment` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} đã quá hạn đóng ngày {han_dong}.
Còn phải đóng: {so_tien}
Vui lòng liên hệ trung tâm để hoàn tất học phí. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} đã quá hạn đóng ngày {han_dong}, còn phải đóng {so_tien}. Vui lòng liên hệ trung tâm.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_khoa_hoc}` | name | 30 | Zalo, SMS | Course name of the enrolment. | Tiếng Anh thiếu nhi A1 (Mẫu) |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{han_dong}` | date | 10 | Zalo, SMS | Payment due date of the instalment or enrolment. | 15/12/2026 |
| `{so_tien}` | money | 20 | Zalo, SMS | Amount still to pay (Còn phải đóng), full amount, never compact. | 1.500.000 ₫ |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Học phí khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) đã quá hạn đóng ngày 15/12/2026.
Còn phải đóng: 1.500.000 ₫
Vui lòng liên hệ trung tâm để hoàn tất học phí. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học phí khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) đã quá hạn đóng ngày 15/12/2026, còn phải đóng 1.500.000 ₫. Vui lòng liên hệ trung tâm.
```

## Length

- Zalo: 320 characters with every parameter at its maximum (limit 400); example 277.
- SMS: 220 characters, 4 segments with every parameter at its maximum (limit 4); example 179 characters, 3 segments.

## Open points

- Factual, no penalty or blame wording (copy guidelines "No blame, no drama").
