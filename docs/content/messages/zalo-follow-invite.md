<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Mời theo dõi Zalo

| | |
|---|---|
| Message type | `zalo_follow_invite` |
| i18n name | `messageTemplates.types.zaloFollowInvite` |
| Sent when | Once for each parent, after consent to messages was recorded for a child (the job zalo.invites, every ten minutes, only with FEATURE_ZALO_LINKING on; ADR 0029 §7). Not sent to a parent who is linked already. |
| Related record | `student` |
| Audience | Guardian only (the parent consents). |
| Stored as | `message_template_default` row for `zalo` (no SMS), synced by `pnpm db:migrate` |

## Zalo ZNS

```text
Kính gửi Quý phụ huynh,
Mời Phụ huynh theo dõi Zalo OA của trung tâm và liên kết Zalo để trung tâm nhận ra tin nhắn của Phụ huynh.
Liên kết chỉ dùng được một lần, trong một tuần. Vui lòng không chuyển cho người khác.
Liên kết Zalo: {lien_ket_zalo}
Trân trọng,
{ten_trung_tam}
```

## SMS

None: this message goes by Zalo only.

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{lien_ket_zalo}` | link | 200 | Zalo | Address of the center's page that links a parent's Zalo (ADR 0029 §2): https:// + tenant subdomain + root domain + /zalo# + a one-time code, made by the worker right before sending. The stored text keeps /zalo#***. Becomes the button URL of the Zalo template. | https://mau-a.example.com/zalo#LK-DEMA-DEMA-DEMA |
| `{ten_trung_tam}` | name | 30 | Zalo | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Mời Phụ huynh theo dõi Zalo OA của trung tâm và liên kết Zalo để trung tâm nhận ra tin nhắn của Phụ huynh.
Liên kết chỉ dùng được một lần, trong một tuần. Vui lòng không chuyển cho người khác.
Liên kết Zalo: https://mau-a.example.com/zalo#LK-DEMA-DEMA-DEMA
Trân trọng,
Trung tâm Mẫu A
```

## Length

- Zalo: 259 characters without the button line "Liên kết Zalo: {lien_ket}" with every parameter at its maximum (limit 400); example 244.

## Open points

- Zalo only, no SMS text: someone Zalo cannot reach by phone does not need an invitation to follow on Zalo, and an SMS costs money (ADR 0029 §7). When Zalo refuses it, nothing else is sent.
- Names the center only, never the child or the parent.
- To confirm with Zalo: that an invitation to follow is approved as a customer care template, and that its button may carry an address with a part after `#` (ADR 0029 §10).
