<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Hỏi thêm về báo vắng

| | |
|---|---|
| Message type | `absence_follow_up` |
| i18n name | `messageTemplates.types.absenceFollowUp` |
| Sent when | A parent's Zalo message about an absence does not say which student, which days or why (#136, ADR 0030); at most two per conversation. |
| Related record | `absence_conversation` |
| Audience | Guardian only (the parent consents). |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
Kính gửi Quý phụ huynh,
Trung tâm đã nhận được tin nhắn báo vắng. Để ghi nhận, trung tâm cần biết thêm: {thong_tin_thieu}.
Vui lòng chọn một nút bên dưới hoặc trả lời tin nhắn này.
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Tin nhắn báo vắng còn thiếu {thong_tin_thieu}. Vui lòng trả lời tin nhắn Zalo của trung tâm.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{thong_tin_thieu}` | phrase | 30 | Zalo, SMS | What an absence message does not say yet, put together by the job (question about an absence): "học viên", "ngày vắng" and "lý do", in that order ("ngày vắng và lý do"). Read after "cần biết thêm:". | ngày vắng và lý do |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm đã nhận được tin nhắn báo vắng. Để ghi nhận, trung tâm cần biết thêm: ngày vắng và lý do.
Vui lòng chọn một nút bên dưới hoặc trả lời tin nhắn này.
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Tin nhắn báo vắng còn thiếu ngày vắng và lý do. Vui lòng trả lời tin nhắn Zalo của trung tâm.
```

## Length

- Zalo: 236 characters with every parameter at its maximum (limit 400); example 209.
- SMS: 137 characters, 3 segments with every parameter at its maximum (limit 4); example 110 characters, 2 segments.

## Open points

- Sent only as a Zalo answer to the parent who wrote, never by SMS: an SMS has no buttons and cannot be answered. The SMS text exists because every type has one.
- Never names a student: the message may be asking which one. The buttons are added by the worker and are not part of the text.
- The missing fields use the absence words ("ngày vắng"), not "ngày nghỉ", which is a center holiday (glossary).
