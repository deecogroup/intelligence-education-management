<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Báo cáo tuần

| | |
|---|---|
| Message type | `weekly_owner_summary` (draft, not seeded) |
| i18n name | `messageTemplates.types.weeklyOwnerSummary` |
| Sent when | Monday morning, the previous week's figures for the center's owner (week 5). |
| Related record | — |
| Audience | The center's owner (staff wording, no form of address). |
| Stored as | Not stored: the type is not in the database yet |

## Zalo ZNS

```text
{ten_trung_tam} – Báo cáo tuần {khoang_ngay}
Tiền đã thu: {tien_da_thu}
Học phí quá hạn: {so_tien_qua_han}
Tỷ lệ chuyên cần: {ty_le_chuyen_can}
Học viên cần gia hạn: {so_hoc_vien_can_gia_han}
Xem tổng quan: {lien_ket}
```

## SMS

```text
{ten_trung_tam}: Báo cáo tuần {khoang_ngay}. Tiền đã thu {tien_da_thu}, học phí quá hạn {so_tien_qua_han}.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{khoang_ngay}` | date_range | 18 | Zalo, SMS | The week, Monday to Sunday. | 07/12 – 13/12/2026 |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |
| `{tien_da_thu}` | money | 20 | Zalo, SMS | Cash collected in the week (Tiền đã thu). | 42.500.000 ₫ |
| `{so_tien_qua_han}` | money | 20 | Zalo, SMS | Tuition overdue at the end of the week. | 3.000.000 ₫ |
| `{ty_le_chuyen_can}` | percent | 4 | Zalo | Attendance rate of the week (Tỷ lệ chuyên cần). | 92% |
| `{so_hoc_vien_can_gia_han}` | count | 4 | Zalo | Students due for renewal under the tenant's renewal reminder rule. | 7 |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |

## Example (fake data)

```text
Trung tâm Mẫu A – Báo cáo tuần 07/12 – 13/12/2026
Tiền đã thu: 42.500.000 ₫
Học phí quá hạn: 3.000.000 ₫
Tỷ lệ chuyên cần: 92%
Học viên cần gia hạn: 7
Xem tổng quan: https://mau-a.example.com/l/Xy7mau
```

```text
Trung tâm Mẫu A: Báo cáo tuần 07/12 – 13/12/2026. Tiền đã thu 42.500.000 ₫, học phí quá hạn 3.000.000 ₫.
```

## Length

- Zalo: 186 characters without the button line "Xem tổng quan: {lien_ket}" with every parameter at its maximum (limit 400); example 150.
- SMS: 136 characters, 3 segments with every parameter at its maximum (limit 4); example 104 characters, 2 segments.

## Open points

- DRAFT, NOT SEEDED: `weekly_owner_summary` is not in the message_type CHECK list of 0030 (ADR 0011: it goes to staff and comes with its own recipient kind in week 5). The sync skips it.
- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
- Staff wording: no form of address (copy guidelines). Figures and layout are decided by the owner summary story (week 5); `{lien_ket}` there is a staff sign-in link, not a portal link.
