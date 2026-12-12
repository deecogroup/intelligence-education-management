<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Chuyển lớp

| | |
|---|---|
| Message type | `class_change` |
| i18n name | `messageTemplates.types.classChange` |
| Sent when | Staff moved a student to another class of the same course (#144, #378): one message per move, about the new roster place, naming the old class, the new class and the first lesson still to come. Filed only with recorded consent and when messaging.class_change_enabled is on (defaults row 321). |
| Related record | `class_enrolment` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin thông báo học viên {ten_hoc_vien} đã được chuyển từ lớp {ten_lop_cu} sang lớp {ten_lop}.
Buổi học đầu tiên của lớp mới: {gio} ngày {ngay}, tại {ten_chi_nhanh}.
Nếu có thắc mắc, vui lòng liên hệ trung tâm.
Xem lịch học: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Học viên {ten_hoc_vien} đã chuyển từ lớp {ten_lop_cu} sang lớp {ten_lop}. Buổi học đầu tiên: {gio} ngày {ngay}, tại {ten_chi_nhanh}.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop_cu}` | name | 30 | Zalo, SMS | Name of the class a student moved out of (class change message; texts put it after "từ lớp", like {ten_lop} after "sang lớp"). | A0-02 (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{gio}` | time | 5 | Zalo, SMS | Session start time. | 18:00 |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{ten_chi_nhanh}` | name | 30 | Zalo, SMS | Branch where the session takes place, as the center named it (texts say "tại {ten_chi_nhanh}" or "Chi nhánh: {ten_chi_nhanh}"). | Quận 1 (Mẫu) |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin thông báo học viên Lê Thu Hà (Mẫu) đã được chuyển từ lớp A0-02 (Mẫu) sang lớp A1-01 (Mẫu).
Buổi học đầu tiên của lớp mới: 18:00 ngày 10/12/2026, tại Quận 1 (Mẫu).
Nếu có thắc mắc, vui lòng liên hệ trung tâm.
Xem lịch học: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Học viên Lê Thu Hà (Mẫu) đã chuyển từ lớp A0-02 (Mẫu) sang lớp A1-01 (Mẫu). Buổi học đầu tiên: 18:00 ngày 10/12/2026, tại Quận 1 (Mẫu).
```

## Length

- Zalo: 361 characters without the button line "Xem lịch học: {lien_ket}" with every parameter at its maximum (limit 400); example 273.
- SMS: 238 characters, 4 segments with every parameter at its maximum (limit 4); example 152 characters, 3 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
- {gio} {ngay} are the first lesson still to come in the new class (app_class_change_first_session), {ten_chi_nhanh} the message's branch.
- The room name ({phong}) is left out on purpose: the first session may have no room (room_name is NULL), and a text may not use a parameter that can be empty.
- The teacher's name and any figure (tuition, balance, lesson count) are never in the message; the family sees the details on the portal timetable.
