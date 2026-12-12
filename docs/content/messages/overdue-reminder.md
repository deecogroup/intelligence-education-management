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
Trung tâm xin thông báo học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} đã quá hạn đóng (hạn đóng: {han_dong}).
Còn phải đóng: {so_tien}
Xem chi tiết học phí: {lien_ket}
Vui lòng liên hệ trung tâm để hoàn tất việc đóng học phí.
Nếu đã đóng học phí, vui lòng bỏ qua tin nhắn này.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} đã quá hạn đóng (hạn {han_dong}), còn phải đóng {so_tien}. Vui lòng liên hệ trung tâm. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_khoa_hoc}` | name | 30 | Zalo, SMS | Course name of the enrolment. | Tiếng Anh thiếu nhi A1 (Mẫu) |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{han_dong}` | date | 10 | Zalo, SMS | Payment due date of the instalment or enrolment. | 15/12/2026 |
| `{so_tien}` | money | 20 | Zalo, SMS | Unpaid part of the instalment the reminder is about (amount of the instalment minus payments applied to it), or the enrolment's balance when it has no payment schedule. Never the total of several instalments. Full amount, never compact. Labelled "Số tiền phải đóng" before the due date and "Còn phải đóng" when overdue. | 1.500.000 ₫ |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin thông báo học phí khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) đã quá hạn đóng (hạn đóng: 15/12/2026).
Còn phải đóng: 1.500.000 ₫
Xem chi tiết học phí: https://mau-a.example.com/l/Xy7mau
Vui lòng liên hệ trung tâm để hoàn tất việc đóng học phí.
Nếu đã đóng học phí, vui lòng bỏ qua tin nhắn này.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học phí khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) đã quá hạn đóng (hạn 15/12/2026), còn phải đóng 1.500.000 ₫. Vui lòng liên hệ trung tâm. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.
```

## Length

- Zalo: 369 characters without the button line "Xem chi tiết học phí: {lien_ket}" with every parameter at its maximum (limit 400); example 326.
- SMS: 264 characters, 4 segments with every parameter at its maximum (limit 4); example 223 characters, 4 segments.

## Open points

- Factual, no penalty or blame wording (copy guidelines "No blame, no drama").
- `{so_tien}` is the unpaid part of the overdue instalment (see the payment reminder).
