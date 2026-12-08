<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Xác nhận buổi học bù

| | |
|---|---|
| Message type | `makeup_confirmation` |
| i18n name | `messageTemplates.types.makeupConfirmation` |
| Sent when | Staff book a make-up session for the student. |
| Related record | `class_session` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin xác nhận buổi học bù của học viên {ten_hoc_vien}:
Lớp: {ten_lop}
Thời gian: {gio} ngày {ngay}
Chi nhánh: {ten_chi_nhanh}
Xem lịch học: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Đã xếp lịch học bù cho học viên {ten_hoc_vien}: lớp {ten_lop}, {gio} ngày {ngay}, tại {ten_chi_nhanh}.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{gio}` | time | 5 | Zalo, SMS | Session start time. | 18:00 |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{ten_chi_nhanh}` | name | 30 | Zalo, SMS | Branch where the session takes place, as the center named it (texts say "tại {ten_chi_nhanh}" or "Chi nhánh: {ten_chi_nhanh}"). | Quận 1 (Mẫu) |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin xác nhận buổi học bù của học viên Lê Thu Hà (Mẫu):
Lớp: A1-01 (Mẫu)
Thời gian: 18:00 ngày 10/12/2026
Chi nhánh: Quận 1 (Mẫu)
Xem lịch học: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Đã xếp lịch học bù cho học viên Lê Thu Hà (Mẫu): lớp A1-01 (Mẫu), 18:00 ngày 10/12/2026, tại Quận 1 (Mẫu).
```

## Length

- Zalo: 259 characters without the button line "Xem lịch học: {lien_ket}" with every parameter at its maximum (limit 400); example 190.
- SMS: 190 characters, 3 segments with every parameter at its maximum (limit 4); example 123 characters, 2 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
