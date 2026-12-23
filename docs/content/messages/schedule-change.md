<!-- Generated from `src/lib/messaging/templates/catalog.ts` by `pnpm content:messages`. Do not edit by hand. -->

# Thay đổi lịch học

| | |
|---|---|
| Message type | `schedule_change` |
| i18n name | `messageTemplates.types.scheduleChange` |
| Sent when | Schedule changes one staff member made within the combining window (moved, cancelled, added, room, teacher or substitute) that concern the student (#139; one message per student and notice), or a class save that staff asked to announce (teacher, room, weekly timetable or start date, #399; its own message). |
| Related record | `schedule_notice` |
| Audience | Guardian (default) or the student, per the student's message recipient choice. Zalo text opens with `{loi_chao}`; SMS uses no form of address. |
| Stored as | `message_template_default` rows for `zalo` and `sms`, synced by `pnpm db:migrate` |

## Zalo ZNS

```text
{loi_chao}
Trung tâm xin thông báo thay đổi lịch học của học viên {ten_hoc_vien}:
Buổi học lớp {ten_lop} lúc {gio} ngày {ngay}: {thay_doi}.
Nếu có thắc mắc, vui lòng liên hệ trung tâm.
Xem lịch học: {lien_ket}
Trân trọng,
{ten_trung_tam}
```

## SMS

```text
{ten_trung_tam}: Thay đổi lịch học của học viên {ten_hoc_vien}, buổi học lớp {ten_lop} lúc {gio} ngày {ngay}: {thay_doi}. Vui lòng xem lịch học trên cổng thông tin hoặc liên hệ trung tâm.
```

## Parameters

| Parameter | Kind | Max length | Used in | Meaning | Example (fake) |
|---|---|---|---|---|---|
| `{loi_chao}` | greeting | 25 | Zalo | Greeting by recipient kind: guardian "Kính gửi Quý phụ huynh,", student "Chào bạn," (i18n `messageTemplates.greeting`). | Kính gửi Quý phụ huynh, |
| `{ten_hoc_vien}` | name | 30 | Zalo, SMS | Student's full name (family, middle, given). | Lê Thu Hà (Mẫu) |
| `{ten_lop}` | name | 30 | Zalo, SMS | Class name as the center entered it. Texts always put it after the word "lớp" ("buổi học lớp {ten_lop}"), so a name that itself starts with "Lớp" reads twice: class names should not start with it. | A1-01 (Mẫu) |
| `{gio}` | time | 5 | Zalo, SMS | Session start time. | 18:00 |
| `{ngay}` | date | 10 | Zalo, SMS | Session date. | 10/12/2026 |
| `{thay_doi}` | phrase | 30 | Zalo, SMS | What happened to the first changed session of a schedule change message, as one short phrase chosen by the worker from the change kind (moved: "đã dời từ 18:00 ngày 10/12", cancelled: "đã hủy", added: "buổi học thêm", room: "đổi phòng học", teacher: "đổi giáo viên"); "và N buổi khác" is appended when the message covers more sessions. Used after the session's own time {gio} {ngay}, which is the new time (the old one for a cancelled session). A class save (#399): "đổi phòng học từ buổi này", "theo lịch học hằng tuần mới" and so on, after the first lesson it applies to. | đã dời từ 18:00 ngày 10/12 |
| `{lien_ket}` | link | 200 | Zalo | Signed portal link created by the worker (ADR 0011 §5): https:// + tenant subdomain (up to 63) + root domain + /l/ + 43-character token. In Zalo ZNS it becomes the button URL when the template is registered. Zalo texts only: at this length it does not fit in an SMS. | https://mau-a.example.com/l/Xy7mau |
| `{ten_trung_tam}` | name | 30 | Zalo, SMS | The center's name as entered in tenant settings. | Trung tâm Mẫu A |

## Example (fake data)

```text
Kính gửi Quý phụ huynh,
Trung tâm xin thông báo thay đổi lịch học của học viên Lê Thu Hà (Mẫu):
Buổi học lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026: đã dời từ 18:00 ngày 10/12.
Nếu có thắc mắc, vui lòng liên hệ trung tâm.
Xem lịch học: https://mau-a.example.com/l/Xy7mau
Trân trọng,
Trung tâm Mẫu A
```

```text
Trung tâm Mẫu A: Thay đổi lịch học của học viên Lê Thu Hà (Mẫu), buổi học lớp A1-01 (Mẫu) lúc 18:00 ngày 10/12/2026: đã dời từ 18:00 ngày 10/12. Vui lòng xem lịch học trên cổng thông tin hoặc liên hệ trung tâm.
```

## Length

- Zalo: 303 characters without the button line "Xem lịch học: {lien_ket}" with every parameter at its maximum (limit 400); example 248.
- SMS: 263 characters, 4 segments with every parameter at its maximum (limit 4); example 210 characters, 4 segments.

## Open points

- SMS has no link: at its maximum length (200 characters) a portal link does not fit in 4 UCS-2 segments with the rest of the text. The Zalo text keeps the link. A shorter link (short code route) would let SMS carry it again (README open points).
- One text for every kind of change (moved, cancelled, added, room, teacher or substitute): the worker fills {thay_doi} with a short phrase for the first changed session by kind, and {gio} {ngay} with that session's time (the new time; the old one for a cancelled session, which has no new time). The phrase ends with "và N buổi khác" when the message covers more sessions. Times are never used unconditionally for the old or the new side: a cancelled session has no new time and an added one no old time (value_missing otherwise).
- The room name ({phong}) and the count of further sessions ({so_thay_doi_khac}) are available to a center's own text but not used here: a room is empty for a cancelled session, and a count of 0 would read badly without conditional text.
- A class save (#399) uses the same text: {gio} {ngay} are the first lesson to come the change applies to, and {thay_doi} is "đổi phòng học từ buổi này", "đổi giáo viên từ buổi này", "theo lịch học hằng tuần mới", "theo ngày khai giảng mới" or, for more than one of these, "đổi thông tin lớp từ buổi này". {phong} is empty then: a center's own text for this message should not use it.
- The teacher's name is never in the message (a substitute is only "đổi giáo viên"); the family sees the details on the portal timetable.
- Wording checked by ux-content: polite, one sentence per change, glossary terms (Hủy, Dời, Buổi học thêm, Phòng học, Giáo viên). Phrases stay under the 30-character ZNS limit; with more sessions the suffix is dropped when the phrase would not fit (the first change is still named).
