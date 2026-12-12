<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Nhắc đóng học phí

| | |
|---|---|
| Message type | `payment_reminder` |
| i18n name | `messageTemplates.types.paymentReminder` |
| Sent when | Before a payment due date with an amount still to pay (timing is a tenant setting). |
| Related record | `enrolment` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin thông báo học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien}:
Số tiền phải đóng: {so_tien}
Hạn đóng: {han_dong}
Xem chi tiết học phí: {lien_ket}
Nếu đã đóng học phí, vui lòng bỏ qua tin nhắn này.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học phí khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien}: số tiền phải đóng {so_tien}, hạn đóng {han_dong}. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_khoa_hoc}` | name | 30 | Zalo, SMS | Course name of the enrolment. | Tiếng Anh thiếu nhi A1 (Mẫu) |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{so_tien}` | money | 20 | Zalo, SMS | Unpaid part of the instalment the reminder is about (amount of the instalment minus payments applied to it), or the enrolment's balance when it has no payment schedule. Never the total of several instalments. Full amount, never compact. Labelled "Số tiền phải đóng" before the due date and "Còn phải đóng" when overdue. | 1.500.000 ₫ |
| `{han_dong}` | date | 10 | Zalo, SMS | Payment due date of the instalment or enrolment. | 15/12/2026 |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin thông báo học phí khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu):
Số tiền phải đóng: 1.500.000 ₫
Hạn đóng: 15/12/2026
Xem chi tiết học phí: https://mau-a.example.com/l/Xy7mau
Nếu đã đóng học phí, vui lòng bỏ qua tin nhắn này.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học phí khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu): số tiền phải đóng 1.500.000 ₫, hạn đóng 15/12/2026. Nếu đã đóng, vui lòng bỏ qua tin nhắn này.
```

## Length

- Zalo: 297 characters without the button line "Xem chi tiết học phí: {lien_ket}" with every parameter at its maximum (limit 400); example 254.
- SMS: 228 characters, 4 segments with every parameter at its maximum (limit 4); example 187 characters, 3 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
- Decision: one reminder per instalment of the payment schedule (spec 02 "Instalments"). `{so_tien}` is the unpaid part of THAT instalment ("Số tiền phải đóng"), not the enrolment's whole balance; for an enrolment without a schedule it is the balance due on `{han_dong}`. To confirm with the owner (defaults row 96).
