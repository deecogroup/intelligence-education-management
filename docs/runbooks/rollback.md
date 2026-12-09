# Rolling back a migration

`pnpm db:rollback` undoes the last applied migration with `drizzle/down/<tag>.sql`, as the owner
role, in one transaction (`--all` undoes every migration and destroys all data).

Some down scripts **refuse by design** while rows they would destroy exist: money history and
audit history are never deleted by a rollback. Export the rows, have the owner decide, remove them
by hand, then run the rollback again. The refusal message names what is in the way.

- **0050 (refunds, transfers, pauses, follow-up tasks):** refuses while any `refund`, `transfer`,
  `transfer_amount`, `pause` or `follow_up_task` row exists (the seed creates some, so a seeded
  database cannot roll back 0050), while `commission_accrual_job` holds refund requests, or while
  `audit_log` holds entries of the actions 0050 added. This is intended, not a bug.
- Earlier migrations that refuse while data exists are listed with each migration in
  `docs/specs/architecture.md` ("The rollback refuses while ...").

## The migration role must be named `iem_owner`

The overdue enrolment guard (`enrolment_overdue_guard`, 0056, ADR 0003) lets the transfer
definer `app_transfer_enrolment` through by testing `current_user = 'iem_owner'`; the seed and
maintenance scripts rely on it too. If the migration role is ever renamed (a different role name
in `DATABASE_OWNER_URL`, a restore into a cluster with another owner), the bypass stops matching
and the guard checks the transfer like any other insert. Transfers of a student with overdue
tuition by the owner or a branch manager then fail with `enrolment_overdue_block`. This fails
closed (nothing is enrolled by mistake), but it is a breakage: keep the role name `iem_owner`, or
change the guard in a new migration together with the rename.
