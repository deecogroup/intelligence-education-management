<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Xác nhận buổi học thử

| | |
|---|---|
| Message type | `trial_confirmation` |
| i18n name | `messageTemplates.types.trialConfirmation` |
| Sent when | Sales, a branch manager or the owner book a lead into a real session as a trial (#154); filed only when the student has recorded messages consent. |
| Related record | `class_session` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin xác nhận lịch học thử của học viên {ten_hoc_vien}:
Lớp: {ten_lop}
Thời gian: {gio} ngày {ngay}
Chi nhánh: {ten_chi_nhanh}
Nếu cần đổi lịch, vui lòng liên hệ trung tâm.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Đã đặt lịch học thử cho học viên {ten_hoc_vien}: lớp {ten_lop}, {gio} ngày {ngay}, tại {ten_chi_nhanh}. Nếu cần đổi lịch, vui lòng liên hệ trung tâm.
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
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin xác nhận lịch học thử của học viên Lê Thu Hà (Mẫu):
Lớp: A1-01 (Mẫu)
Thời gian: 18:00 ngày 10/12/2026
Chi nhánh: Quận 1 (Mẫu)
Nếu cần đổi lịch, vui lòng liên hệ trung tâm.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Đã đặt lịch học thử cho học viên Lê Thu Hà (Mẫu): lớp A1-01 (Mẫu), 18:00 ngày 10/12/2026, tại Quận 1 (Mẫu). Nếu cần đổi lịch, vui lòng liên hệ trung tâm.
```

## Length

- Zalo: 306 characters with every parameter at its maximum (limit 400); example 237.
- SMS: 237 characters, 4 segments with every parameter at its maximum (limit 4); example 170 characters, 3 segments.

## Open points

- No portal link: a lead's family usually has no portal account yet (defaults row 43). Wording by the architect for #154, reviewed by ux-content (#313 item 9): lịch học thử and Đã đặt lịch học thử follow the glossary's trial terms (Đặt lịch học thử), not the make-up wording xếp lịch.
- One per booking: a trial cancelled and booked again sends a new confirmation, also for the same session (defaults row 231, 0174).
- Not sent when the trial is cancelled before the worker picks it up (the place is gone: related_mismatch), nor once the session is cancelled or has started (cancelled, 0094).
