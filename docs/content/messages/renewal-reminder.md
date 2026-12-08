<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Nhắc gia hạn

| | |
|---|---|
| Message type | `renewal_reminder` |
| i18n name | `messageTemplates.types.renewalReminder` |
| Sent when | An enrolment of a course sold by sessions reaches the tenant's renewal threshold (sessions left). |
| Related record | `enrolment` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} còn lại {so_buoi} buổi.
Nếu học viên muốn tiếp tục học, vui lòng liên hệ trung tâm để gia hạn.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Khóa học {ten_khoa_hoc} của học viên {ten_hoc_vien} còn lại {so_buoi} buổi. Nếu học viên muốn tiếp tục học, vui lòng liên hệ trung tâm để gia hạn.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_khoa_hoc}` | name | 30 | Zalo, SMS | Course name of the enrolment. | Tiếng Anh thiếu nhi A1 (Mẫu) |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{so_buoi}` | count | 3 | Zalo, SMS | Sessions left in the enrolment. | 3 |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) còn lại 3 buổi.
Nếu học viên muốn tiếp tục học, vui lòng liên hệ trung tâm để gia hạn.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Khóa học Tiếng Anh thiếu nhi A1 (Mẫu) của học viên Lê Thu Hà (Mẫu) còn lại 3 buổi. Nếu học viên muốn tiếp tục học, vui lòng liên hệ trung tâm để gia hạn.
```

## Length

- Zalo: 241 characters with every parameter at its maximum (limit 400); example 205.
- SMS: 204 characters, 4 segments with every parameter at its maximum (limit 4); example 170 characters, 3 segments.

## Open points

- No price or promotion in the text: a care message with an offer reads as advertising, which Zalo refuses for ZNS (copy guidelines).
- Sessions only: courses sold by months (`course.billing_unit = 'months'`) have no sessions left to count. They need a variant (e.g. "hết hạn ngày {ngay_het_han}") or a separate message type, and a renewal threshold in days; until then the worker must not send this text for them. Open question (defaults row 96).
