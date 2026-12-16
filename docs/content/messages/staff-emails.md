# Staff emails (invitation, password reset, data export ready)

| | |
|---|---|
| Keys | `messageTemplates.staffEmail.invitation`, `.passwordReset` and `.dataExportReady` (`subject`, `body`) in `messages/vi.json` |
| Sent by | The email channel (#178): `EMAIL_DRIVER` selects `fake` or `smtp`; the invitation by the staff invitation story, the password reset by #179 |
| Audience | A staff member (owner, branch manager, accountant, sales, teacher, HR); staff wording, no form of address beyond "Xin chào," |
| Format | Plain text, one subject line. No HTML, no tracking, no images |
| Consent | Not applicable: account emails to staff, not family messages |

## Invitation

Subject:

> Lời mời tham gia {centerName}

Body:

```text
Xin chào,

Bạn được mời tham gia hệ thống quản lý của {centerName}. Vui lòng mở liên kết dưới đây để đặt mật khẩu và kích hoạt tài khoản. Liên kết có hiệu lực trong {validity} và chỉ dùng được một lần:

{link}

Nếu bạn không mong đợi lời mời này, vui lòng bỏ qua email.

Trân trọng,
{centerName}
```

## Password reset

Subject:

> Đặt lại mật khẩu {centerName}

Body:

```text
Xin chào,

Chúng tôi nhận được yêu cầu đặt lại mật khẩu tài khoản của bạn tại {centerName}. Vui lòng mở liên kết dưới đây để đặt mật khẩu mới. Liên kết có hiệu lực trong {validity} và chỉ dùng được một lần:

{link}

Nếu bạn không yêu cầu, vui lòng bỏ qua email này; mật khẩu hiện tại vẫn giữ nguyên.

Trân trọng,
{centerName}
```

## Data export ready (`data_export_ready`, #181)

Sent to the owner who asked for the export, when the file is ready.

Subject:

> Dữ liệu của {centerName} đã sẵn sàng để tải về

Body:

```text
Xin chào,

Bản xuất toàn bộ dữ liệu của {centerName} mà bạn yêu cầu đã sẵn sàng. Vui lòng đăng nhập và mở liên kết dưới đây để tải về. Tệp có thể tải về trong {validity}, sau đó sẽ bị xóa:

{link}

Nếu bạn không yêu cầu xuất dữ liệu, vui lòng liên hệ bộ phận hỗ trợ ngay.

Trân trọng,
{centerName}
```

## Variables

- `{centerName}`: the center's name as staff entered it.
- `{link}`: a single-use https link on the center's own subdomain, made by the caller.
- `{validity}`: "60 phút" for the password reset (`PASSWORD_RESET_VALID_MINUTES`, #179; change
  both together); for the invitation "72 giờ" (`STAFF_INVITATION_VALID_HOURS`, #77; the database allows 72 hours at
  most, so change it in the migration, the constant and this text together).

`data_export_ready` (issue #181, `messageTemplates.staffEmail.dataExportReady`): sent to the owner who asked
when the export is ready. `{link}` is the plain address of Settings → Data export on the center's own host
(not a token: the page needs the owner's sign-in, so a forwarded email leaks nothing); `{validity}` is
"24 giờ" (`DATA_EXPORT_TTL_HOURS`; the database fixes it in `data_export_expires_check`).

Nothing else goes in: no person's name, no role, no other personal data.

## Example (fake data)

```text
Xin chào,

Chúng tôi nhận được yêu cầu đặt lại mật khẩu tài khoản của bạn tại Trung tâm Mẫu A. Vui lòng mở liên kết dưới đây để đặt mật khẩu mới. Liên kết có hiệu lực trong 60 phút và chỉ dùng được một lần:

https://mau-a.example.com/dat-mat-khau/Xy7mau

Nếu bạn không yêu cầu, vui lòng bỏ qua email này; mật khẩu hiện tại vẫn giữ nguyên.

Trân trọng,
Trung tâm Mẫu A
```

## Open points

- Stored only in `messages/vi.json`, not in `message_template` (its channel list is `zalo`, `sms`) and
  not editable by a center. Moving them into the template tables needs a schema change (issue #178 report).
- The invitation lifetime is not decided.
- The weekly owner summary email text is part of the owner summary story (week 5).
