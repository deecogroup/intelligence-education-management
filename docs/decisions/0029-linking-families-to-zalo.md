# 0029 – Linking families to the center's Zalo account

**Status:** Proposed (architect, 2026-12-30, issue #137). Builds on ADR `0011`, `0020` and `0028` (PR 669,
merged). Amended with migration `0187`: see "Changes made with the migration". Business questions: `defaults.md` rows 52 and 473 to 479.

> **The Zalo facts in §10 are from memory.** Zalo's documentation could not be opened while this was written.
> Each is *unverified*. The design depends on only one of them: that a person can send a text to the Official
> Account (OA) and that it reaches our webhook. Everything else may turn out differently without a new design.

## Context

`guardian_channel_link` (`0028`) says which parent a Zalo user is. Until now only the simulator writes it. #137
fills it, invites parents to follow the OA, and shows staff whether a family is linked.

- A Zalo user id proves nothing about who the person is. Something must tie it to a parent: a phone number
  Zalo gives us, or a secret we gave to that parent.
- A follow event most likely carries **no phone number**. A parent shares one in a separate step.
- We do not know whether a link to an OA can carry a token that comes back with the follow event.
- One parent per phone number and center is a database rule (`guardian_tenant_phone_key`, row 375).

## Options

**How the token comes back**

1. Inside the address that opens the OA: least work for the parent, but it may not exist.
2. **As a code the parent sends to the OA as a message.** Uses the one event we already receive. It costs
   the parent a copy, a paste and a tap.

**What the QR code opens**

1. The OA itself: the code would have to be typed from the staff screen.
2. **A page of the center that shows the code, copies it, and opens the OA.** If Zalo turns out to support a
   token in its address, only this page and the event parser change.

**What staff can read**

1. A policy that lets staff read `guardian_channel_link`: they would see Zalo ids.
2. **A function that returns only the state.**

## Decision

### 1. Two ways to link, and what each proves

| Way | `source` of the link | What ties the Zalo user to the parent |
|---|---|---|
| Code from the staff QR | `staff_code` | Staff gave it to that parent |
| Code in the invitation | `invitation` | It went to the parent's phone on record |
| Phone number shared with the OA | `shared_phone` | The number is the parent's, **if** Zalo proves it (§3) |

`simulator` is the fourth value, for links made on the simulator page.

### 2. The code: table `guardian_link_code`

- 12 characters from 32 (no `0`, `O`, `1`, `I`), 60 random bits, written `LK-7K3M-9QWT-4HXP`. Only its
  SHA-256 is stored. Nobody can show a code again; staff make a new one.
- Single use. A staff code lives 24 hours, an invitation code 7 days (row 474). A new staff code ends that
  parent's earlier unused staff codes; the same for invitation codes.
- The address is `https://<center>/zalo#LK-…`. The part after `#` is never sent to our server, so the code is
  in no access log, opening the page uses nothing up, and the page cannot be used to test codes. The page needs no
  sign-in and shows the center's name, the code and three steps: copy, open Zalo and follow, send. It names no
  parent or child.
- The page needs the OA id for `https://zalo.me/<oa id>`. That id is public, but it is stored with the login,
  so `getZaloAccountId` reads that one column as the `system` actor.

**Reading it back.** A text that is, as a whole, a code (any case, with or without separators, `LK` required)
is a link request. Anything else is an ordinary message.

| Code | Result |
|---|---|
| Valid | Link made, code used. **The text is not stored** as a message |
| Used by the same Zalo user for the same parent | Nothing changes (a repeated delivery) |
| Valid, but this Zalo user is linked to another parent | The link does not move. Code used, outcome `already_linked`; staff see it in the dialog |
| Expired, unknown, or used by someone else | Stored for review as `{"kind":"link_code","outcome":…}`, without the code |

The code row is locked while it is read, so two people cannot use one code.

### 3. Shared phone numbers

The phone is normalised (`normalizeVnPhone`) and compared for equality with `guardian.phone` of active
parents. It links only when **exactly one** parent matches and the Zalo user is not linked to another one.

**The number must be proven.** If the form Zalo shows lets a person type any number, a stranger could type a
parent's number and be taken for that parent. So `ZALO_SHARED_PHONE_PROVEN=on|off`, default **off**: when off,
a match does not link and goes to review. Tests and staging set it `on`. Production turns it on only after
the fact is checked (§10).

A number that does not link is stored once in `inbound_message`, with `sender_phone` when it is valid, status
`needs_review`, no parent, and `payload = {"kind":"contact","outcome":…}`:
`no_match`, `ambiguous`, `already_linked`, `unproven` or `invalid_phone`. The name and address that Zalo may send
with it are never read. Without a Zalo message id, `external_id` is the hash of the body (`0028` §4).

**AC4, two parents on one phone.** The database does not allow it, so `ambiguous` cannot happen today. The
rule stays in code and is tested, in case the database rule is ever relaxed. The real cases that reach staff are
the other outcomes, usually a parent whose number is not on record.

**The staff list.** #137 adds no list. These rows appear in the list of unmatched messages from the second PR of
#135, which must show both new `kind`s in words. Only the owner sees them (row 470). AC4 is met when that list is
merged. To resolve a row, staff correct the phone on the profile or show that parent a QR code.

### 4. Following and unfollowing

- **Follow, sender unknown:** nothing is stored. A Zalo id without a parent is useless and personal.
- **Unfollow, sender linked:** the link stays and `unfollowed_at` is set. The id still says who the person is,
  and following again clears it without a new code. The event's time is kept (`follow_event_at`), and an
  older event that arrives late changes nothing.
- An event we cannot read as one of these is answered as today (`0028` §4).

### 5. When a link is made or ends

Making a link also sets the parent on that Zalo user's earlier messages that have none. Text messages
**keep** `needs_review`, so #136 never acts on an old message by itself. Waiting `contact` and `link_code` rows
become `processed`.

| Event | Links |
|---|---|
| Staff press "remove link" | All Zalo links of that parent end, and all their unused codes. Messages already matched stay with the parent |
| Phone corrected or changed | `shared_phone` and `invitation` links end, and unused invitation codes expire: the old number may have been a stranger's. `staff_code` links stay |
| Two parents merged | Links and codes move to the kept parent. The phone change inside a merge ends nothing |
| Another OA connected, or the login removed | All links and codes of the center end, because the ids belong to one OA (*unverified*) |
| `messages` consent withdrawn | The link stays; nothing is sent, because consent is checked at every send (row 477) |
| Child unlinked from the parent, or left | The link stays: it is about the parent |

The phone and OA rules are database triggers, because phones change on several paths and the OA through a
command.

### 6. What staff see

`app_guardian_zalo_status(student_id)` returns one row per parent of that child: `linked`, `unfollowed` or `none`,
and since when. No Zalo id, no number of links. The badge says "linked", "unfollowed" or "not linked".
Someone who sent a code without following counts as linked: we may not be able to tell. It is
one call per page, not one per parent.

The dialog asks for the state of its own code every 4 seconds while it is open and visible, for at most
10 minutes, and shows `waiting`, `linked`, `already_linked` or `expired`.

| Role | Sees the state | QR code, remove link |
|---|---|---|
| Owner | All | Yes |
| Branch manager, sales | Children of their branches | Yes |
| Accountant | Children of their branches | No (403) |
| HR, teacher | No (403) | No (403) |
| Parent, student | No | No |

The issue names sales and branch managers only; the owner is added because the owner can do everything they can
(row 473). In code: permission resource `zalo_links`, read and write as above. The database functions check role
and branch again. A child of another branch or center is "not found".

**A parent shared across branches.** When the parent also has a child outside the caller's branches, only the owner makes
a code or removes the link: whoever holds the link is that parent for every child. This is the rule for editing such a
parent (row 83). Branch staff still see the state. They get their own error, `zalo_links.guardian_shared_other_branch`,
which the dialog and the menu must explain. It says that a child elsewhere exists, as row 83 already does, never which.

### 7. The invitation

**Message type `zalo_follow_invite`**, about the `student` whose consent was recorded, recipient always a
guardian, consent **not** exempt. The text names the center only, never the child. New parameter
`{lien_ket_zalo}`, the address of §2 with an invitation code.

**Zalo only, no SMS text.** Someone Zalo cannot reach by phone does not need an invitation to follow on Zalo, and
an SMS costs money. The catalogue must therefore allow a type without an SMS text; the delivery code already
passes over a channel without a template. When Zalo refuses it, the message is `failed` and nothing else is sent.

**Who files it.** A system job every 10 minutes, `zalo.invites`, from `app_zalo_invites_due()`. A job, not the
consent code: consent is recorded in three places, and the portal's may not file messages. Listed are parents who:

- have a child whose latest `messages` decision is "granted", made in the last 2 days;
- would receive that child's messages (not when the child chose to receive them alone);
- have a phone, are not merged, not linked, and **never had this message**, for any child.

So both parents get one invitation each, and switching the feature on does not write to every existing family
(row 475). The job files nothing while the type is switched off. When the real Zalo channel is on, it also files
nothing unless the center's login is active **and** the text has its Zalo template id: a certain failure would use
up the one invitation.

**Once.** "Never had this message" is checked in the function, and the job holds an advisory lock per center. A
unique index on the parent would break merging two parents who were both invited. The queue's own key covers
one child and parent as before. Withdrawing and granting again sends no second invitation.

**At pickup** the worker sets it `cancelled` if the parent has been linked meanwhile. The code is made in the
transaction that sets `sending`, like a portal link, for the phone number the worker read: if the parent has another
number by then, the transaction fails and the worker starts again. Only the channel receives the code. `rendered_text` keeps
`/zalo#***`, and a CHECK refuses a stored text with a code. Quiet hours, the daily limit, approval and the log apply
as to every message.

### 8. Not in #137: sending through the link

`zaloUserId` stays `null` in `deliver.ts`. Every message keeps going by phone number, linked or not.

- A free text to a follower is allowed only for a while after they wrote (`0020` §6), so it cannot replace
  templates.
- It would send a child's data to whoever holds the link. That needs its own decision on which `source` is enough.

It belongs with the first feature that answers a parent (#136). For the same reason the OA does not confirm
"you are linked"; staff see it, and the page tells the parent they are done after sending.

### 9. Switch, audit, QR code

- **`FEATURE_ZALO_LINKING=on|off`**, default off: the page, badge, dialog, job, and the reading of codes, follow events
  and shared phones. Off, the webhook behaves as in `0028`. Outside production without a connected OA, the
  page says "test mode" instead of opening Zalo, and the simulator plays the parent.
- **Audit:** `guardian.channel_linked` gets `via` (the source); new `guardian.channel_unlinked` (`channel`,
  `reason: staff`) and `guardian.link_code_created` (`channel`), for staff codes. Never a code, phone or Zalo
  id. Links ended by a trigger have no entry of their own: the entry of the phone change exists, and the connect
  command prints how many links it ended.
- **QR code:** `uqr` (MIT, no dependencies, about 80 kB, pinned). It returns the squares; we draw them as SVG on
  the server, so nothing is added to the browser bundle and no outside service sees the code. `qrcode` brings
  three dependencies for PNG and a command line; `qrcode-generator` is seven times larger.
- **Export:** `guardian_link_code` is excluded as `secret`; the links stay `internal`.

### 10. Zalo as we know it (*all unverified*)

| What we assume | If it is wrong |
|---|---|
| Follow: `{"event_name":"follow","oa_id","follower":{"id"},"timestamp"}`; `unfollow` the same. No phone | If it has a phone, pass it to the rule of §3 |
| Shared phone: `user_submit_info` with `sender.id`, `recipient.id` and `info.phone` (`84…`), after the person fills in a form the OA sent | Change the parser. Codes still work |
| The form may let people type any number | If Zalo proves the number, set `ZALO_SHARED_PHONE_PROVEN=on` |
| Who sends that form: the center sets it up in Zalo's own OA tools, for example as a greeting | If only the API can, it comes with the first replies (#136). Until then nobody shares a phone |
| `https://zalo.me/<oa id>` opens the OA, on a phone and in Zalo's own browser | Change one address |
| A code pasted in the chat arrives as `user_send_text`, also from someone who does not follow | Nothing links. **The one fact the design needs** |
| A user id is the same after unfollowing and following again | The parent links again |
| A template may carry our address with a part after `#` in its button | The page then opens without a code and says to ask the center for one |
| Zalo approves an invitation to follow as a customer care template | No invitation is sent; leave the type off. The QR code still works |

Add these to the checks before go-live (#671).

## Changes made with the migration

`0187` and `src/lib/messaging/zalo-link/` follow the decision. These points were added or settled:

1. **No role may file `zalo_follow_invite`**, not even the owner: only the job. Otherwise staff could use up or repeat
   the one invitation.
2. **The type has no text in the catalogue yet.** The invitation PR adds the Zalo-only text and `{lien_ket_zalo}`, and
   removes the type from `MESSAGE_TYPES_WITHOUT_TEXT`. Until the switch is on, the message filter hides the type.
3. **A stronger proof replaces a weaker one.** When someone already linked through an invitation or a shared phone
   sends a staff code for the same parent, the link becomes `staff_code` and survives a phone change.
4. **A code sent again** by the same person gives the first answer and changes nothing, also after staff removed the
   link. It does not link again.
5. **Follow events:** one older than the link is ignored; a time that is missing or in the future counts as now.
6. **The state of a code** can be read only by the person who made it.
7. **Invitations** are listed only for children who are leads or enrolled.
8. **The check at pickup** is `isZaloInviteObsolete`, not a change of the function that fills in the text.
9. **Old codes:** a new staff code deletes that parent's codes made more than 30 days ago.
10. **Races:** a phone change or a merge at the same moment as a link makes the transaction fail. The webhook answers
    500 and Zalo delivers again.

From the review of PR 674, not built with the migration (the two "PR 3" rows are built with PR 3):

| Point | Where |
|---|---|
| Changing the OA id ends every link of the center, also by a typing mistake. The connect command shows the number of links before it changes the id, asks for confirmation, prints the number ended (§9) and writes an audit entry. Built: without `--change-account` the command shows the number and changes nothing; with it, one `guardian.channel_unlinked` entry per parent, `reason: account_changed`, actor `system` | PR 3, linking |
| `guardian_link_code.used_by` keeps Zalo ids: point 9 deletes old codes only when staff make a new one. A periodic job deletes codes 30 days after they were made, for all parents | PR 5, invitation (it adds the job `zalo.invites`); the delete function is in migration `0192` (`deleteOldLinkCodes`). It runs daily for every center, also with the switch off |
| "My code is LK-…" is an ordinary message, so its body would be stored with a working code. Pass every stored body through `redactLinkCodes`, and extend it to all forms the parser accepts (lower case, no separators) | PR 3, linking |
| From the review of PR 675: an account change with no linked parent leaves no audit entry. New action `message_channel.account_changed` (`0192`), one entry per change with the old and new account id (public, and the center's own) and the number of parents unlinked, next to the entries per parent | PR 5 writes it in the connect command |

The PR numbers are those of "Order of work".

## Screens

For the owner's approval in the clickable demo, at 375 px and 1280 px, before any screen is built:

1. **Enrolment page, card "Zalo":** each parent with their state; "show QR code"; no parent on record; center
   not connected to Zalo; accountant (state only).
2. **QR dialog:** QR code, code, "copy link", valid until; linked; already linked to another parent; expired with
   "make a new code"; could not check.
3. **Student profile, parents section:** badge linked, not linked, unfollowed; menu with "show QR code" and
   "remove link"; the confirmation.
4. **Page `/zalo` for parents (phone first):** with a code; copied; without a code; center not connected.
5. **List of unmatched messages** (screen of #135): a shared phone without a match, linked to another parent, not
   proven; an expired code.
6. **Settings, message texts:** the invitation, a type without an SMS text.
7. **The invitation** as the parent reads it in Zalo.

The simulator page gets follow, unfollow, share phone and send code. It is not in the demo.

## Order of work

1. This record, the defaults and the demo pages (screens above). Owner approves.
2. PR 669 merges (done). **Migration and contract** (architect; `0187`).
3. **Linking** (`integrations-ai`): parser, codes, rules of §2 to §5, simulator. No screen for staff.
4. **Screens** (`fullstack-builder`): enrolment card, dialog, badge, removal, page `/zalo`.
5. **Invitation** (`integrations-ai`): type, text without SMS, job, worker.

Each PR is behind the switch. 3 and 5 can run side by side only if 5 waits for the code functions of 3. #137 closes
with the last of 4, 5 and the second PR of #135.

## Consequences

- Linking takes a parent about four taps. That is the price of not depending on an unknown Zalo feature.
- Whoever sends the code first is linked, also when the parent forwarded it. Staff can remove the link; messages that
  person sent meanwhile stay with the parent.
- A parent who changes their number after an invitation has to link again.
- One Zalo account is one parent. A couple sharing one phone can link only one of them.
- In production AC1 depends on Zalo approving the template, AC2 on the checks of §10, and AC4 on the list of #135.
- The overview figure "families linked to Zalo" (#514) can be built from the links once this is merged.
