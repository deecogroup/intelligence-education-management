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

Azure was checked on 2026-12-27 in Microsoft's published documentation source; the SES review process in an
older published copy of the AWS guide. The rest is general knowledge, because the providers' sites could not
be reached. **Check prices and terms at sign-up.** See "What was checked" below.

| | For | Against |
|---|---|---|
| **Amazon SES, Singapore** | SMTP; pay per use (about USD 0.10 per 1,000, no monthly fee); region near Vietnam; bounces by webhook (SNS) | AWS account and a manual review before it sends to anyone; plainer tools |
| Postmark | SMTP; transactional mail only, strong delivery reputation; simplest bounce webhook | Monthly fee even at tiny volume; data in the US |
| Resend, Brevo | SMTP; quick setup; free tiers | Free tiers have daily limits; Brevo also carries marketing mail |
| Azure Communication Services (ACS) Email | SMTP; one account and bill if we host on Azure | **Being retired: closed to new customers since 2026-10-23, ends 2028-09-30** |
| Own mail server, or a Gmail/Outlook mailbox | No new supplier | Poor delivery or low limits; no bounce webhook |

## Decision

**Amazon SES in Singapore (`ap-southeast-1`), over SMTP, with the existing driver.** Cost is close to zero at
our volume, it works from any host, and staff addresses and links are processed in Singapore, not the US.

**Why not Azure, given that hosting may be Azure?** One account and one bill would be simpler, and ACS Email
would have worked with our driver. But Microsoft is retiring it, and resources created on or after 2026-10-23
get no access to retiring services. We have no Azure account yet, so we could not start using it. Hosting on
Azure with email on SES works: the worker only needs outbound access to port 587. The cost is a second account
to secure and pay for.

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

## What was checked

ACS Email, from the `MicrosoftDocs/azure-docs` repository (`articles/communication-services`):

| Topic | Finding |
|---|---|
| Status | Email is on the retiring list (`whats-new.md`, September 2026; retirement notice on every email page) |
| Our driver | Would fit unchanged: `smtp.azurecomm.net`, port 587, STARTTLS, user and password. No API driver needed. The password is a Microsoft Entra client secret |
| Domain | Custom domain with SPF and DKIM. DMARC is our own DNS record with any provider |
| Bounces | Delivery events by webhook through Event Grid (delivered, bounced, suppressed, and others) |
| Data location | "Asia Pacific" can be chosen, not a country; data may pass through other regions |
| Limits | 30 emails a minute and 100 an hour per subscription; more on request, up to 72 hours, not automatic |
| Price | Example in the docs: USD 0.25 per 1,000 emails plus USD 0.12 per GB. Marked as illustrative |

SES, from the archived AWS guide: a new account can send only to verified addresses, 200 a day, until AWS
approves it; AWS says it first replies within 24 hours and may ask for more information or refuse.

**Not verified:** current SES and Postmark prices and terms, current SES review times, and how well any provider
delivers to mailboxes hosted in Vietnam. No published figures were found for the last one; setup rule 5 tests it.

## Consequences

- **Bounces are not in the app yet.** `sent` means SES accepted the email. Until a webhook is built, bounce
  notices go to a mailbox someone reads. SES may also silently skip an address that bounced before.
- The webhook is a separate issue (#666). It must verify the SNS signature and store SES's own message id: SES
  replaces the `Message-ID` that the driver records today, so bounces could not be matched. It may need a
  migration.
- While the SES account is in its trial mode or paused, SES refuses mail with a 554 reply. The driver treats
  that as final, so those emails are not retried. Do not set `EMAIL_DRIVER=smtp` before the review is passed.
- No center may get the subdomain `mail`: it is a reserved name (migration `0184_reserve_mail_subdomain`).
- Staff email addresses leave Vietnam. Include this in the legal check (row 80).

## Needed before it can go live

| Who | What |
|---|---|
| Owner | Accept this record; the product's domain; an AWS account with company billing (also if hosting is on Azure); an address that receives bounces and DMARC reports |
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
