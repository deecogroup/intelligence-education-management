<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Nhắc gia hạn

| | |
|---|---|
| Message type | `renewal_reminder` |
| i18n name | `messageTemplates.types.renewalReminder` |
| Sent when | An enrolment reaches one of the tenant's renewal reminder days before the course's last day (messaging.renewal_reminder_days_before; #128). The amount and offer dates are computed when the message is picked up. |
| Related record | `enrolment` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} {thoi_han_khoa}.
Khóa học tiếp theo: {ten_khoa_hoc_tiep}
Học phí áp dụng: {so_tien} ({han_uu_dai})
Xem chi tiết: {lien_ket}
Vui lòng liên hệ trung tâm để gia hạn.
Nếu đã gia hạn, vui lòng bỏ qua tin nhắn này.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học viên {ten_hoc_vien}, khóa {ten_khoa_hoc} {thoi_han_khoa}. Khóa tiếp {ten_khoa_hoc_tiep}: học phí {so_tien} ({han_uu_dai}). Liên hệ để gia hạn.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_khoa_hoc}` | name | 30 | Zalo, SMS | Course name of the enrolment. | Tiếng Anh thiếu nhi A1 (Mẫu) |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{thoi_han_khoa}` | phrase | 30 | Zalo, SMS | Where the current course stands, one phrase chosen by the worker (renewal reminder): "còn lại 3 buổi" for a course counted in sessions, "kết thúc ngày dd/MM/yyyy" for a course sold by months (no sessions to count). Used right after the course and student names. | còn lại 3 buổi |
| `{ten_khoa_hoc_tiep}` | name | 30 | Zalo, SMS | Course offered for the renewal: the renewal's next course, else the current course (renewal reminder; texts put it after "Khóa học tiếp theo:"). | Tiếng Anh thiếu nhi A2 (Mẫu) |
| `{so_tien}` | money | 20 | Zalo, SMS | Unpaid part of the instalment the reminder is about (amount of the instalment minus payments applied to it), or the enrolment's balance when it has no payment schedule. Never the total of several instalments. Full amount, never compact. Labelled "Số tiền phải đóng" before the due date and "Còn phải đóng" when overdue. | 1.500.000 ₫ |
| `{han_uu_dai}` | phrase | 30 | Zalo, SMS | The period the renewal amount {so_tien} holds, one phrase chosen by the worker (renewal reminder): "ưu đãi đến hết ngày dd/MM/yyyy" with an early-renewal offer open, "ưu đãi từ dd/MM đến dd/MM/yyyy" before its window opens, "theo bảng học phí hiện hành" without one. Never the reason for a discount and never another student's name (defaults row 340). | ưu đãi đến hết ngày 10/01/2027 |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) còn lại 3 buổi.
Khóa học tiếp theo: Tiếng Anh thiếu nhi A2 (Mẫu)
Học phí áp dụng: 1.500.000 ₫ (ưu đãi đến hết ngày 10/01/2027)
Xem chi tiết: https://mau-a.example.com/l/Xy7mau
Vui lòng liên hệ trung tâm để gia hạn.
Nếu đã gia hạn, vui lòng bỏ qua tin nhắn này.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học viên Lê Thu Hà (Mẫu), khóa Tiếng Anh thiếu nhi A1 (Mẫu) còn lại 3 buổi. Khóa tiếp Tiếng Anh thiếu nhi A2 (Mẫu): học phí 1.500.000 ₫ (ưu đãi đến hết ngày 10/01/2027). Liên hệ để gia hạn.
```

## Length

- Zalo: 391 characters without the button line "Xem chi tiết: {lien_ket}" with every parameter at its maximum (limit 400); example 330.
- SMS: 265 characters, 4 segments with every parameter at its maximum (limit 4); example 206 characters, 4 segments.

## Open points

- Draft wording for ux-content to polish (#128, defaults rows 96, 340-341, 344).
- One text for both billing units: `{thoi_han_khoa}` reads "còn lại N buổi" for a course counted in sessions and "kết thúc ngày …" for a course sold by months, so there is no month variant of the whole text.
- `{so_tien}` and `{han_uu_dai}` come from the same price rules as the enrol form (`renewalOffer`), computed when the worker picks the message up, never stored in `message.params`. The text never says why a discount applies and never names another student (defaults row 340).
- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
