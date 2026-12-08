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
