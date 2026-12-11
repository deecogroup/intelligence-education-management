<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Thay đổi lịch học

| | |
|---|---|
| Message type | `schedule_change` |
| i18n name | `messageTemplates.types.scheduleChange` |
| Sent when | Schedule changes one staff member made within the combining window (moved, cancelled, added, room, teacher or substitute) that concern the student (#139; one message per student and notice). |
| Related record | `schedule_notice` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin thông báo thay đổi lịch học của học viên {ten_hoc_vien}:
Buổi học lớp {ten_lop} lúc {gio_cu} ngày {ngay_cu} được dời sang {gio_moi} ngày {ngay_moi}.
Nếu có thắc mắc, vui lòng liên hệ trung tâm.
Xem lịch học: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Buổi học lớp {ten_lop} của học viên {ten_hoc_vien} lúc {gio_cu} ngày {ngay_cu} được dời sang {gio_moi} ngày {ngay_moi}. Nếu có thắc mắc, vui lòng liên hệ trung tâm.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{gio_cu}` | time | 5 | Zalo, SMS | Start time before the change. | 18:00 |
| `{ngay_cu}` | date | 10 | Zalo, SMS | Session date before the change. | 10/12/2026 |
| `{gio_moi}` | time | 5 | Zalo, SMS | Start time after the change. | 17:30 |
| `{ngay_moi}` | date | 10 | Zalo, SMS | Session date after the change. | 12/12/2026 |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin thông báo thay đổi lịch học của học viên Lê Thu Hà (Mẫu):
Buổi học lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026 được dời sang 17:30 ngày 12/12/2026.
Nếu có thắc mắc, vui lòng liên hệ trung tâm.
Xem lịch học: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Buổi học lớp A1-01 (Mẫu) của học viên Lê Thu Hà (Mẫu) lúc 18:00 ngày 10/12/2026 được dời sang 17:30 ngày 12/12/2026. Nếu có thắc mắc, vui lòng liên hệ trung tâm.
```

## Length

- Zalo: 307 characters without the button line "Xem lịch học: {lien_ket}" with every parameter at its maximum (limit 400); example 256.
- SMS: 227 characters, 4 segments with every parameter at its maximum (limit 4); example 178 characters, 3 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
- Covers a moved session only (glossary "Dời buổi học"). A cancelled session has no new time: it needs its own wording, either a new message type or a variant. Open question for the analyst; not invented here.
- A change of teacher or room alone sends nothing.
