# 0028 – Incoming Zalo messages

**Status:** Proposed (architect, 2026-12-30, issue #135). Builds on ADR `0009` and `0020`. Business
questions: `defaults.md` rows 52, 470, 471 and 472.

> **The Zalo facts in §8 are from memory.** Zalo's documentation could not be opened while this was
> written. Each is marked *unverified* and must be checked against `developers.zalo.me` before the
> webhook is switched on in production. Tests written before that check test our reading, not Zalo's.

## Context

Parents write to their center's Zalo Official Account (OA). #135 receives, checks and stores each
message once and finds the parent. #137 will link parents, #136 will read free text, #134 will give staff
a review queue. There is no real account yet, so everything runs on a simulator.

- One Zalo app serves all centers, so Zalo calls **one** address. The center is known only from the
  OA id in the message, before any tenant context exists.
- `inbound_message` (`0063`) already stores each provider message once per center. Nothing stored which
  parent a Zalo user is.

## Options

**Matching a sender**

1. Phone number: a Zalo message carries no phone number (*unverified*).
2. A `zalo_user_id` column on `guardian`: every staff role that reads parents would read it, and staff who
   edit parents could write it. One parent with two phones does not fit.
3. **A table only the `system` actor reads.**

**When to answer Zalo**

1. Queue the raw event, process it later: a second store of personal data, and a job for one lookup and
   one insert.
2. **Store and match in one short transaction, then answer.** Slow work (AI, #136) gets its own job later.

**Quick-reply data**

1. Signed payloads: they do not add safety. The parent is known from the sender's link, and the reader
   must check that the child is theirs anyway.
2. **Plain text with a prefix, treated as untrusted input.**

## Decision

### 1. Address

`POST /api/webhooks/zalo` on the **root domain** only; on a center's subdomain it is "not found". No
session and no Origin check: the signature protects it.

### 2. Signature and switch

| Variable | Meaning |
|---|---|
| `ZALO_WEBHOOK_SECRET` | The key Zalo signs events with (secret store; web app only) |
| `ZALO_APP_ID` | As in ADR `0020`; the web app now needs it too |

- `ZALO_WEBHOOK_SECRET` unset: the address answers 404 in every environment. There is no fallback key
  and no "skip the check" setting. This is the off switch.
- Secret set without `ZALO_APP_ID`: startup error naming the variable. The secret must have at least 16
  characters.
- The web app must not be given `ZALO_APP_SECRET` or `CHANNEL_CREDENTIAL_KEY` (ADR `0020`), so
  `ZALO_APP_ID` alone must stay valid there. Today's all-or-none check runs only with
  `MESSAGE_CHANNEL=zalo`, which belongs to the worker.
- The signature is computed over the **raw bytes** of the body and compared in constant time, before the
  body is used for anything but reading `timestamp` and `app_id`. `app_id` must be ours.
- **Production never accepts a fake message.** The simulator does not call this address: it calls the
  storing function directly, from a page that does not exist in production (§7).

### 3. Finding the center

`resolveTenantByChannelAccount(channel, accountId)` (`src/db`) calls the definer
`app_tenant_for_channel_account` (`drizzle/0186_inbound_zalo.sql`): the active center whose
`message_channel_credential` has that OA id, whatever the login's status. The database refuses it inside a
center's context and to every actor but `system`. Everything after runs in `withSystemActor(tenantId)`.

### 4. Storing once and answering

One transaction: look up the link, then `INSERT ... ON CONFLICT (tenant_id, channel, external_id) DO NOTHING`.
A repeated delivery writes nothing. No network call and no job before the answer.

> Amended by ADR `0030` §2 (#136): a matched `received` message also sends the job `inbound.process`, in a savepoint of this
> transaction. Still no network call.

| Case | Answer |
|---|---|
| Stored, or already stored | 200 |
| Event we do not handle; OA of no active center | 200, nothing stored (otherwise Zalo keeps repeating it) |
| Missing or wrong signature, other `app_id` | 401 |
| Body over 64 KiB | 413 |
| Signed but not readable as an event | 400 |
| Database error | 500, so Zalo sends it again |

Logs hold the event name and outcome only: never the text, the sender or the OA id. A database error also goes
to the error reporter and the error counter, without its message or stack.

A message without Zalo's message id gets `sha256:<hex of the raw body>` as its `external_id`.
`received_at` is the event's own time, or now when that is missing or in the future.

### 5. What is stored

| Message | `body` | `payload` | `status` when matched | `status` when not matched |
|---|---|---|---|---|
| Text | the text, at most 5000 characters | – | `received` | `needs_review` |
| Quick reply | – | parsed (§6) | `received` | `needs_review` |
| Quick reply that does not parse | the text | – | `needs_review` | `needs_review` |
| Picture, sticker, file, voice, location | its caption, if any | `{"kind":"unsupported","event":"<name>"}` | `needs_review` | `needs_review` |

Collected as little as possible, because messages may be about a child's health: no attachment or its
address, no profile name or picture, and no raw event. Control characters that Postgres refuses (NUL) are
removed.

**Matching:** the sender's Zalo user id in `guardian_channel_link`, nothing else. No match by phone, name
or text. A message is never matched to a parent of another center. When #137 links a sender, it also sets
the parent on that sender's earlier unmatched messages.

`guardian_channel_link` `(tenant_id, channel, external_user_id) -> guardian_id`: one Zalo user is one
parent; a parent may have several. The table is for the `system` actor only (#137 AC5). That does not make
Zalo ids invisible to staff: `inbound_message.sender_zalo_user_id` can be read at the database by the staff
who may read the message (§9) and is in the owner's data export.
Merging two parents moves the links to the kept one. #135 writes links only from the simulator. If a center
connects a different OA, its links are useless because the ids belong to one OA (*unverified*): #137 must
delete them then.

### 6. Quick replies

A button sends this text, read without AI:

```
#iem/absence/1?student=<uuid>&from=YYYY-MM-DD&to=YYYY-MM-DD&reason=sick|family|travel|other
```

Every field is optional, but at least one must be there: a button "which child?" carries only `student`.
`to` needs `from`, and must not be before it. An unknown or repeated field, or a wrong value, means "does
not parse". The reasons are the portal form's (`REASON_CHOICES`). Stored as
`{"kind":"absence","version":1,"studentId":…,"fromDate":…,"toDate":…,"reason":…}`, absent fields left out.

**Untrusted:** anyone can type this text. #135 only parses it. It records **no absence** and opens no
conversation. #136 picks up matched `received` messages: it must check that the child is one of the matched
parent's, ask for what is missing, and record the absence. #134 shows what stays unclear.

### 7. Simulator

`/dev/zalo-inbound` on a center's subdomain, in development, test and **staging**; "not found" in
production. This widens ADR `0009` §4 for this one path: `/dev/outbox` stays closed on staging. Staging can be
reached from the internet, so the page and its actions need a signed-in **owner** of that center.

It builds a Zalo-shaped event and runs the same parser and storing function as the webhook. The center is
the page's own, never an OA id. Its sender ids start with `sim-`; real ones are digits (*unverified*).

### 8. Zalo as we know it (*all unverified*)

- Header `X-ZEvent-Signature: mac=<hex>`, where the hex is
  `sha256(appId + rawBody + timestamp + OA secret key)`: a plain SHA-256, not an HMAC. `timestamp` is the
  body's field, in milliseconds, as a string. The OA secret key is a value of the app's webhook page, not
  the app secret, and is the same for all OAs of the app.
- Text: `{"app_id","event_name":"user_send_text","timestamp","sender":{"id"},"recipient":{"id"},"message":{"msg_id","text"}}`.
  `sender.id` is the person, `recipient.id` the OA. Others: `user_send_image`, `user_send_sticker`,
  `user_send_file`, `user_send_audio`, `user_send_location`, `user_send_link`, `user_send_gif`.
- A pressed button of type `oa.query.hide` or `oa.query.show` arrives as `user_send_text` with the
  button's payload as the text (at most 1000 characters).
- `oa_send_*` events repeat what the OA itself sent. `follow` and `unfollow` belong to #137.
- `app_id` arrives as a string. If Zalo sent a number, every event would currently answer 401 and nothing
  would be stored. Check this before go-live.
- Zalo expects 200 within about 2 seconds and repeats a delivery that failed.
- Setting the address may need a proof of domain ownership and one test call that has to answer 200.
- The OA may answer a person free of charge for a limited time after they wrote (ADR `0020` §6).

**Also required before the webhook is switched on in production:**

- The reverse proxy limits the body size and the request rate of this address. The app's 64 KiB limit is
  the only one in the code.
- A signed event has no maximum age, so an old one can be sent again. Today the repeat is not stored twice.
  Once messages can be deleted (row 471), a replay would bring a deleted message back: decide a maximum age
  before then.

### 9. Who sees messages, and audit

No policy changes. As since `0063`: the owner reads every message; branch managers and sales read the messages
of parents who have a child they can see. An **unmatched** message has no branch, so only the **owner**
sees it (row 470). The accountant, HR, teachers and the portal see none.

- Receiving is not audited: the row is the record.
- `inbound_message.list_viewed` (number of rows) when the owner opens the list, `inbound_message.reviewed` (new status),
  `guardian.channel_linked` (channel). Never a text, name or Zalo id.

**Keeping messages:** nothing is deleted yet; the app role cannot delete them. How long to keep them is
row 471. Messages are in the owner's data export; the links are not (`internal`).

## Consequences

- The staff list of unmatched messages needs the owner's approval in the clickable demo first, so it is a
  second PR. AC2 is met only when both are merged, and the webhook must not be switched on in production before it.
- Until #136, a matched message stays `received` and no screen shows it. This is a second reason to keep the webhook
  off in production until then.
- A center's messages are dropped while it is suspended.
- If the signature rule in §8 is wrong, every real event answers 401 and nothing is stored. It fails closed.
