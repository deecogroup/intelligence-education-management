<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Xác nhận báo vắng

| | |
|---|---|
| Message type | `absence_confirmation` |
| i18n name | `messageTemplates.types.absenceConfirmation` |
| Sent when | A parent's absence report (one session, or a date range) is recorded; one message per report. |
| Related record | `absence_report` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm đã nhận được báo vắng của học viên {ten_hoc_vien} từ ngày {tu_ngay} đến ngày {den_ngay}.
Trung tâm xin cảm ơn.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Đã nhận được báo vắng của học viên {ten_hoc_vien} từ ngày {tu_ngay} đến ngày {den_ngay}. Xin cảm ơn.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{tu_ngay}` | date | 10 | Zalo, SMS | First day of an absence report (the session's date for a one-session report). | 10/12/2026 |
| `{den_ngay}` | date | 10 | Zalo, SMS | Last day of an absence report, included (same as tu_ngay for one day). | 11/12/2026 |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm đã nhận được báo vắng của học viên Lê Thu Hà (Mẫu) từ ngày 10/12/2026 đến ngày 11/12/2026.
Trung tâm xin cảm ơn.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Đã nhận được báo vắng của học viên Lê Thu Hà (Mẫu) từ ngày 10/12/2026 đến ngày 11/12/2026. Xin cảm ơn.
```

## Length

- Zalo: 206 characters with every parameter at its maximum (limit 400); example 174.
- SMS: 149 characters, 3 segments with every parameter at its maximum (limit 4); example 119 characters, 2 segments.

## Open points

- One confirmation per absence report, whatever the number of sessions it covers: the text names the report's date range (`absence_report.from_date`/`to_date`), not a class or time, so a report for several days or classes is confirmed once. A report for one session or one day sends the same date twice ("từ ngày 10/12/2026 đến ngày 10/12/2026"). Whether a single-day variant naming the class and time is wanted is an open question (defaults row 96).
- The text confirms receipt only. It does not promise a make-up session or say whether the absence counts as excused: those depend on the center's rules and come in the make-up confirmation.
