<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Đề nghị xác nhận đồng ý

| | |
|---|---|
| Message type | `consent_request` |
| i18n name | `messageTemplates.types.consentRequest` |
| Sent when | A student has no recorded consent; sent to a guardian only (CHECK in 0030, defaults row 27). |
| Related record | `student` |
| Audience | Guardian only (the parent consents). |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
Kính gửi Quý phụ huynh,
Để nhận thông báo và xem thông tin học tập của học viên {ten_hoc_vien}, Phụ huynh vui lòng xác nhận đồng ý trên cổng thông tin. Xin cảm ơn.
Xác nhận đồng ý: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Để nhận thông báo và xem thông tin học tập của học viên {ten_hoc_vien}, Phụ huynh vui lòng xác nhận đồng ý trên cổng thông tin. Xin cảm ơn.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Để nhận thông báo và xem thông tin học tập của học viên Lê Thu Hà (Mẫu), Phụ huynh vui lòng xác nhận đồng ý trên cổng thông tin. Xin cảm ơn.
Xác nhận đồng ý: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Để nhận thông báo và xem thông tin học tập của học viên Lê Thu Hà (Mẫu), Phụ huynh vui lòng xác nhận đồng ý trên cổng thông tin. Xin cảm ơn.
```

## Length

- Zalo: 222 characters without the button line "Xác nhận đồng ý: {lien_ket}" with every parameter at its maximum (limit 400); example 192.
- SMS: 187 characters, 3 segments with every parameter at its maximum (limit 4); example 157 characters, 3 segments.

## Open points

- Exempt from "no messages without consent" (defaults row 27). Always to a guardian, so the greeting is fixed.
- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points). The parent signs in to the portal with a one-time code to reach the consent step.
- The consent screen wording is still a placeholder pending the legal check (docs/content/portal-consent.md, defaults rows 27 and 80); this text names no scope details so it need not change with it.
