# One-time code (portal sign-in)

| | |
|---|---|
| Key | `messageTemplates.oneTimeCode.sms` in `messages/vi.json` |
| Sent by | Portal sign-in (#43) through the one-time code channel (#42, ADR 0009) |
| Audience | Parent or student; the text uses no form of address, so it fits both |
| Channels | SMS (fake channel until a provider is chosen); Zalo ZNS later with the same two values |
| Consent | Exempt from "no messages without consent" (defaults row 27) |

## Text

> Mã xác nhận đăng nhập {centerName}: {code}. Mã có hiệu lực trong 5 phút. Vui lòng không chia sẻ mã này cho bất kỳ ai.

## Variables

- `{centerName}`: the center's name as staff entered it.
- `{code}`: six digits.

Nothing else goes in: no student or parent name, no other personal data. "5 phút" matches the
code lifetime in ADR 0004 §8; change both together.

## Open points

- Length: with diacritics an SMS segment holds 70 characters, so this text takes two or three
  segments depending on the center's name. Whether the provider needs unaccented text that
  fits one segment is a question in `docs/decisions/defaults.md` row 26.
- Tenants cannot edit this template yet (templates editor is out of scope for week 2).
