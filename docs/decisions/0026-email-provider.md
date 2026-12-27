# 0026 – Email provider for production

**Status:** Proposed (architect, 2026-12-27; the owner asked the architect to pick). Only the owner can move
it to Accepted. `defaults.md` row 79. (0022 is on `main`; 0024 and 0025 are used by open PRs.)

## Context

We send few emails, all to staff: invitations and password resets (each with a single-use link) and the
weekly owner summary (ADR `0023`). An invitation or reset that lands in spam locks someone out, so delivery
matters more than price.

- The code needs **SMTP only**: `EMAIL_DRIVER=smtp` (`src/lib/messaging/email/smtp.ts`) sends plain text with
  login and required TLS (587 STARTTLS or 465). Any provider with an SMTP relay works without a code change.
- Hosting is undecided (ADR `0001`), so the provider must not depend on it.
- We need our own sending domain (SPF, DKIM, DMARC) and bounce notices by webhook.

## Options

Compared from general knowledge: the providers' sites could not be reached when this was written. **Check
prices and terms at sign-up.**

| | For | Against |
|---|---|---|
| **Amazon SES, Singapore** | SMTP; pay per use (about USD 0.10 per 1,000, no monthly fee); region near Vietnam; bounces by webhook (SNS) | AWS account and a manual review before it sends to anyone; plainer tools |
| Postmark | SMTP; transactional mail only, strong delivery reputation; simplest bounce webhook | Monthly fee even at tiny volume; data in the US |
| Resend, Brevo | SMTP; quick setup; free tiers | Free tiers have daily limits; Brevo also carries marketing mail |
| Azure Communication Services | SMTP; fits if we stay on Azure | Ties email to an open hosting decision |
| Own mail server, or a Gmail/Outlook mailbox | No new supplier | Poor delivery or low limits; no bounce webhook |

## Decision

**Amazon SES in Singapore (`ap-southeast-1`), over SMTP, with the existing driver.** Cost is close to zero at
our volume, it works from any host, and staff addresses and links are processed in Singapore, not the US.

**Fallback: Postmark**, if AWS refuses or delays the review, or the delivery test below fails. Switching means
new DNS records and new env values, no code.

Setup rules:

1. Send from a subdomain used for nothing else, e.g. `no-reply@mail.<domain>`, one sender for all centers.
2. DKIM on, a custom MAIL FROM domain so SPF aligns, DMARC starting at `p=none`, then `quarantine` once
   reports are clean.
3. Open and click tracking **off**: it would rewrite single-use links.
4. The SMTP login may only send, and only from this domain. It lives in the production secret store.
5. Before go-live, send a test invitation, reset and summary to Gmail, Outlook and one mailbox hosted in
   Vietnam. All must reach the inbox with SPF, DKIM and DMARC passing.

Staging keeps the fake driver; `parseEnv` refuses `smtp` there.

## Consequences

- **Bounces are not in the app yet.** `sent` means SES accepted the email. Until a webhook is built, bounce
  notices go to a mailbox someone reads. SES may also silently skip an address that bounced before.
- The webhook is a separate issue. It must verify the SNS signature and store SES's own message id: SES
  replaces the `Message-ID` that the driver records today, so bounces could not be matched. It may need a
  migration.
- While the SES account is in its trial mode or paused, SES refuses mail with a 554 reply. The driver treats
  that as final, so those emails are not retried. Do not set `EMAIL_DRIVER=smtp` before the review is passed.
- No center may get the subdomain `mail`. It is not in `RESERVED_SUBDOMAINS` yet; add it with the setup issue.
- Staff email addresses leave Vietnam. Include this in the legal check (row 80).

## Needed before it can go live

| Who | What |
|---|---|
| Owner | Accept this record; the product's domain; an AWS account with company billing; an address that receives bounces and DMARC reports |
| Platform owner | In SES Singapore: verify the domain, create the SMTP login, set up bounce notices, request production access |
| Platform owner | DNS: 3 DKIM `CNAME`; `MX` and SPF `TXT` on the MAIL FROM subdomain; DMARC `TXT` at `_dmarc`. SES shows the exact values |
| Platform owner | Production env vars (below), on the **worker only**: the web app never sends email |

```
EMAIL_DRIVER=smtp
EMAIL_FROM=no-reply@mail.<domain>
EMAIL_SMTP_HOST=email-smtp.ap-southeast-1.amazonaws.com
EMAIL_SMTP_PORT=587
EMAIL_SMTP_SECURE=off        # off = STARTTLS required
EMAIL_SMTP_USER=             # secret store
EMAIL_SMTP_PASSWORD=         # secret store
```

Never commit the login or its password.
