<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Xác nhận báo vắng

| | |
|---|---|
| Message type | `absence_confirmation` |
| i18n name | `messageTemplates.types.absenceConfirmation` |
| Sent when | A parent's absence report is recorded for a session. |
| Related record | `absence_report` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm đã nhận báo vắng của học viên {ten_hoc_vien} cho buổi học lớp {ten_lop} lúc {gio} ngày {ngay}.
Xin cảm ơn đã báo cho trung tâm.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Đã nhận báo vắng của học viên {ten_hoc_vien} cho buổi học lớp {ten_lop} lúc {gio} ngày {ngay}. Xin cảm ơn.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. | Lớp A1-01 (Mẫu) |
| `{gio}` | time | 5 | Zalo, SMS | Session start time. | 18:00 |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm đã nhận báo vắng của học viên Lê Thu Hà (Mẫu) cho buổi học lớp Lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026.
Xin cảm ơn đã báo cho trung tâm.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Đã nhận báo vắng của học viên Lê Thu Hà (Mẫu) cho buổi học lớp Lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026. Xin cảm ơn.
```

## Length

- Zalo: 247 characters with every parameter at its maximum (limit 400); example 200.
- SMS: 179 characters, 3 segments with every parameter at its maximum (limit 4); example 134 characters, 2 segments.

## Open points

- The text confirms receipt only. It does not promise a make-up session or say whether the absence counts as excused: those depend on the center's rules and come in the make-up confirmation.
