// pg-boss queues of the message queue (issue #80, ADR 0011 §1, §7). Shared by the migrate step
// (scripts/db/pgboss.mts creates and updates them as the owner role), the web app (enqueue) and
// the worker (src/jobs). No server-only import: the worker and the migrate step run outside Next.
import { z } from "zod";
import type { Queue } from "pg-boss";

/** pg-boss schema, created and upgraded only by the migrate step (iem_owner). */
export const PGBOSS_SCHEMA = "pgboss";

/** One job per message: render, check and deliver it. */
export const DELIVER_QUEUE = "message.deliver";
/**
 * One job per staff email (issue #178, ADR 0011 §9): render, mint the link and deliver it. Swept
 * by the same `message.sweep` job as the family messages.
 */
export const STAFF_MESSAGE_DELIVER_QUEUE = "staff_message.deliver";
/** Scheduled every minute: re-sends jobs for due messages that lost theirs. */
export const SWEEP_QUEUE = "message.sweep";
export const SWEEP_CRON = "* * * * *";
/**
 * Scheduled daily (issue #118): opens and closes overdue follow-up tasks, per active tenant, as
 * the system actor. No job data: the tenants are read when the job runs.
 */
export const OVERDUE_SYNC_QUEUE = "tuition.overdue_sync";
/** 00:30 in OVERDUE_SYNC_TZ, after the day has turned over for the center. */
export const OVERDUE_SYNC_CRON = "30 0 * * *";
export const OVERDUE_SYNC_TZ = "Asia/Ho_Chi_Minh";
/**
 * Scheduled daily (issue #127): creates due renewals and their follow-up tasks, closes, reopens and
 * renews them (app_renewal_sync), per active tenant, as the system actor. No job data.
 */
export const RENEWAL_SYNC_QUEUE = "renewal.sync";
/** 00:45 in RENEWAL_SYNC_TZ, after the overdue sync (00:30) so the day has turned over for the center. */
export const RENEWAL_SYNC_CRON = "45 0 * * *";
export const RENEWAL_SYNC_TZ = "Asia/Ho_Chi_Minh";
/**
 * Scheduled daily (issue #119): files the payment reminders and the overdue reminders that are due
 * today (app_tuition_reminders_due), per active tenant, as the system actor. No job data.
 */
export const TUITION_REMINDERS_QUEUE = "tuition.reminders";
/** 00:50 in TUITION_REMINDERS_TZ, after the overdue sync (00:30); the messages wait for quiet hours. */
export const TUITION_REMINDERS_CRON = "50 0 * * *";
export const TUITION_REMINDERS_TZ = "Asia/Ho_Chi_Minh";

/**
 * Daily at 00:55: files the renewal reminders that are due today (app_renewal_reminders_due,
 * issue #128), per active tenant, as the system actor. No job data. After the renewal sync
 * (00:45), which creates and closes the renewals the reminders are about.
 */
export const RENEWAL_REMINDERS_QUEUE = "renewal.reminders";
export const RENEWAL_REMINDERS_CRON = "55 0 * * *";
export const RENEWAL_REMINDERS_TZ = "Asia/Ho_Chi_Minh";
/**
 * Every five minutes: files the homework reminders that are due now (app_homework_reminders_due,
 * issue #129), per active tenant, as the system actor. No job data and no time zone: the function
 * decides per tenant from its time zone and messaging.homework_reminder_minute.
 */
export const HOMEWORK_REMINDERS_QUEUE = "homework.reminders";
export const HOMEWORK_REMINDERS_CRON = "*/5 * * * *";
/**
 * Scheduled daily (issue #125): expires available make-up credits past their date
 * (app_makeup_credit_expire_due), per active tenant, as the system actor. No job data.
 */
export const MAKEUP_EXPIRE_QUEUE = "makeup.expire";
/** 00:40 in MAKEUP_EXPIRE_TZ: after the overdue sync (00:30), before the renewal sync (00:45), so sessions left count the day's expiries. */
export const MAKEUP_EXPIRE_CRON = "40 0 * * *";
export const MAKEUP_EXPIRE_TZ = "Asia/Ho_Chi_Minh";
/**
 * Scheduled every five minutes (issue #117, architecture.md §4 "Migrated: referrals, vouchers,
 * discount requests, targets and commission"): per active tenant, as the system actor, turns
 * pending commission accrual requests (written with payments, voids and refunds) into commission
 * lines. No job data: the tenants and requests are read when the job runs.
 */
export const COMMISSION_ACCRUAL_QUEUE = "commission.accrue";
export const COMMISSION_ACCRUAL_CRON = "*/5 * * * *";
/** Requests handled per tenant per transaction; the rest wait for the next run. */
export const COMMISSION_ACCRUAL_BATCH = 500;

/**
 * Scheduled every five minutes (issue #149, architecture.md "Migrated: referral rewards"), only while
 * FEATURE_REFERRALS is on: per active tenant, as the system actor, rewards the recorded referrals whose
 * referred student has made a first payment (app_referral_reward_pending). No job data.
 */
export const REFERRAL_REWARD_QUEUE = "referral.reward";
export const REFERRAL_REWARD_CRON = "*/5 * * * *";
/** Referrals handled per tenant per transaction; the rest wait for the next run. */
export const REFERRAL_REWARD_BATCH = 500;

/**
 * Scheduled daily (issue #161, ADR 0019, architecture.md "Migrated: owner alerts"), only while FEATURE_OWNER_ALERTS is on:
 * per active tenant, as the system actor, measures each branch (app_owner_alert_measures), compares the measures with the
 * center's alert thresholds (pure rules) and opens, refreshes or clears the owner_alert rows; opening one notifies. No
 * job data.
 */
export const OWNER_ALERTS_QUEUE = "owner.alerts";
/** 06:30 in OWNER_ALERTS_TZ: after the night's overdue, make-up and renewal syncs (00:30 to 00:45), before the office opens; "today" is each center's own. */
export const OWNER_ALERTS_CRON = "30 6 * * *";
export const OWNER_ALERTS_TZ = "Asia/Ho_Chi_Minh";

/**
 * Scheduled every five minutes (issue #162, ADR 0023, architecture.md "Migrated: weekly owner summary"), only while
 * FEATURE_WEEKLY_SUMMARY is on: per active tenant, as the system actor, asks whether the center's weekly owner summary is
 * due now (its weekday and time are tenant settings, read in the center's time zone) and files one email per active owner
 * for the week that has ended (once per owner and week). No job data.
 */
export const OWNER_WEEKLY_SUMMARY_QUEUE = "owner.weekly_summary";
export const OWNER_WEEKLY_SUMMARY_CRON = "*/5 * * * *";

/**
 * Scheduled every five minutes (issue #183, ADR 0016): raises an alert when a center has too many
 * failed messages in the last hour or the oldest due delivery job has waited too long. No job
 * data; it reads counts and ages only and sends nothing to families.
 */
export const QUEUE_ALERTS_QUEUE = "ops.queue_alerts";
export const QUEUE_ALERTS_CRON = "*/5 * * * *";

/**
 * Scheduled every minute (issue #139, architecture.md §4 "Migrated: schedule change messages"): per
 * active tenant, as the system actor, gathers staff members' schedule changes whose combining
 * window has closed into notices (app_schedule_notice_collect) and files one schedule_change
 * message per affected student. Does nothing while FEATURE_SCHEDULE_MESSAGES is off. No job data.
 */
export const SCHEDULE_NOTICES_QUEUE = "schedule.notices";
export const SCHEDULE_NOTICES_CRON = "* * * * *";

/**
 * Scheduled hourly (issue #361, ADR 0017): deletes the ended windows of the per-IP counters across
 * centers (a platform table, no tenant). No job data.
 */
export const SIGNED_OUT_CLEANUP_QUEUE = "auth.signed_out_cleanup";
export const SIGNED_OUT_CLEANUP_CRON = "17 * * * *";

/**
 * Scheduled daily (issue #182, architecture.md §4 "Migrated: active-student usage counts"): per
 * active tenant, as the system actor, recalculates the active-student counts per branch for the
 * previous and the current month of the center. No job data.
 */
export const USAGE_COUNT_QUEUE = "usage.count";
/** 01:15 in USAGE_COUNT_TZ, after the other daily jobs (00:30 to 00:45) so the day has turned over for the center. */
export const USAGE_COUNT_CRON = "15 1 * * *";
export const USAGE_COUNT_TZ = "Asia/Ho_Chi_Minh";
/**
 * Manual (issue #182): recalculates one month for one center or every active center; enqueued by
 * `pnpm usage recalculate`. Payload strictly `{ month, tenantId }`, ids and a month only.
 */
export const USAGE_RECALCULATE_QUEUE = "usage.recalculate";

/** The only payload of a usage.recalculate job; `tenantId: null` = every active center. Strict. */
export const usageRecalculatePayloadSchema = z
  .object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), tenantId: z.uuid().nullable() })
  .strict();
export type UsageRecalculatePayload = z.infer<typeof usageRecalculatePayloadSchema>;

/** The payload of a usage.recalculate job, or null when it carries anything else (the job is dropped). */
export function parseUsageRecalculatePayload(data: unknown): UsageRecalculatePayload | null {
  const r = usageRecalculatePayloadSchema.safeParse(data);
  return r.success ? r.data : null;
}

/**
 * One job per owner's data export (issue #181, ADR 0018 §4): builds the ZIP and files the email.
 * Payload strictly `{ tenantId, exportId, requestedBy }`, ids only. Retried twice with a backoff;
 * the job is safe to repeat (it starts again from `running`).
 */
export const DATA_EXPORT_BUILD_QUEUE = "data_export.build";
/**
 * Scheduled hourly (issue #181): per active tenant, as the system actor, deletes the files of
 * exports past their 24 hours and fails exports stuck in `queued` or `running` for over 6 hours.
 * No job data.
 */
export const DATA_EXPORT_CLEANUP_QUEUE = "data_export.cleanup";
export const DATA_EXPORT_CLEANUP_CRON = "7 * * * *";
/** An export still `queued` or `running` after this many hours is failed, so it cannot block a center for ever. */
export const DATA_EXPORT_STUCK_HOURS = 6;

/** The only payload of a data_export.build job: ids only. Strict. */
export const dataExportPayloadSchema = z
  .object({ tenantId: z.uuid(), exportId: z.uuid(), requestedBy: z.uuid() })
  .strict();
export type DataExportPayload = z.infer<typeof dataExportPayloadSchema>;

/** Builds the payload; throws for anything but three uuids. */
export function dataExportPayload(tenantId: string, exportId: string, requestedBy: string): DataExportPayload {
  return dataExportPayloadSchema.parse({ tenantId, exportId, requestedBy });
}

/** Reads a job's data; null when it is not exactly `{ tenantId, exportId, requestedBy }`. */
export function parseDataExportPayload(data: unknown): DataExportPayload | null {
  const r = dataExportPayloadSchema.safeParse(data);
  return r.success ? r.data : null;
}

/**
 * Reads what a parent wrote on Zalo (issue #136, ADR 0030): one job per parent, singleton key = the guardian id,
 * so a parent's messages are never read by two jobs at once. Payload strictly `{ tenantId, guardianId }`.
 */
export const INBOUND_PROCESS_QUEUE = "inbound.process";
/**
 * Every minute, per active tenant, as the system actor: a new job for messages whose job was lost, and unanswered
 * questions past their time go to staff (issue #136). No job data.
 */
export const ABSENCE_SWEEP_QUEUE = "absence.sweep";
export const ABSENCE_SWEEP_CRON = "* * * * *";

/** The only payload of an inbound.process job: ids only. Strict. */
export const inboundProcessPayloadSchema = z.object({ tenantId: z.uuid(), guardianId: z.uuid() }).strict();
export type InboundProcessPayload = z.infer<typeof inboundProcessPayloadSchema>;

/** Reads a job's data; null when it is not exactly `{ tenantId, guardianId }`. */
export function parseInboundProcessPayload(data: unknown): InboundProcessPayload | null {
  const r = inboundProcessPayloadSchema.safeParse(data);
  return r.success ? r.data : null;
}

/**
 * Scheduled every ten minutes (issue #137, ADR 0029 §7), only while FEATURE_ZALO_LINKING is on: per active tenant, as
 * the system actor, files the one invitation to follow the center on Zalo for each parent who is due. No job data.
 */
export const ZALO_INVITES_QUEUE = "zalo.invites";
export const ZALO_INVITES_CRON = "*/10 * * * *";

/**
 * Scheduled daily, also with FEATURE_ZALO_LINKING off (issue #137, ADR 0029): per active tenant, as the system actor,
 * deletes link codes made over 30 days ago, with the Zalo ids they hold. No job data.
 */
export const ZALO_CODE_CLEANUP_QUEUE = "zalo.code_cleanup";
export const ZALO_CODE_CLEANUP_CRON = "50 0 * * *";
export const ZALO_CODE_CLEANUP_TZ = "Asia/Ho_Chi_Minh";

/**
 * Queue options. Retries of a channel failure (1, 5, 30 minutes, #80 AC5) are NOT pg-boss
 * retries: the worker records the attempt on the message row and sends a new job with
 * `startAfter` (./backoff.ts), so the row stays the record. pg-boss's own retry only covers an
 * unexpected error in the handler (database down, a bug), after which the sweeper takes over.
 *
 * `stately` with the message id as singleton key: at most one waiting and one running job per
 * message, so the sweeper and a retry can never make two jobs deliver one message at once (the
 * worker also locks the row and checks its status).
 */
export const QUEUES = {
  [DELIVER_QUEUE]: {
    policy: "stately",
    retryLimit: 2,
    retryDelay: 60,
    expireInSeconds: 300,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [STAFF_MESSAGE_DELIVER_QUEUE]: {
    // Same shape as the family queue: the singleton key is the staff message id.
    policy: "stately",
    retryLimit: 2,
    retryDelay: 60,
    expireInSeconds: 300,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [SWEEP_QUEUE]: {
    policy: "singleton",
    retryLimit: 0,
    expireInSeconds: 300,
    deleteAfterSeconds: 24 * 3600,
  },
  [OVERDUE_SYNC_QUEUE]: {
    policy: "singleton",
    // One retry after 5 minutes: a short database outage at 00:30 must not skip the day. The sync
    // is idempotent (a second run changes nothing), so a retry is safe.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [RENEWAL_SYNC_QUEUE]: {
    policy: "singleton",
    // Like the overdue sync: one retry after 5 minutes. The sync is idempotent (a second run the
    // same day changes nothing), so a retry is safe.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [TUITION_REMINDERS_QUEUE]: {
    policy: "singleton",
    // One retry after 5 minutes. Filing is idempotent (the message idempotency key), so a retry is safe.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [RENEWAL_REMINDERS_QUEUE]: {
    policy: "singleton",
    // Like the tuition reminders: one retry after 5 minutes; filing is idempotent.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [HOMEWORK_REMINDERS_QUEUE]: {
    policy: "singleton",
    // Every five minutes: no pg-boss retry needed, the next run files what is still due and
    // filing is idempotent (the message idempotency key).
    retryLimit: 0,
    expireInSeconds: 600,
    deleteAfterSeconds: 24 * 3600,
  },
  [MAKEUP_EXPIRE_QUEUE]: {
    policy: "singleton",
    // Like the renewal sync: one retry after 5 minutes; the expiry is idempotent.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [COMMISSION_ACCRUAL_QUEUE]: {
    policy: "singleton",
    // No pg-boss retry: the next run five minutes later picks up whatever is still pending, and
    // the accrual is idempotent (a done request is never handled twice).
    retryLimit: 0,
    expireInSeconds: 600,
    deleteAfterSeconds: 24 * 3600,
  },
  [REFERRAL_REWARD_QUEUE]: {
    policy: "singleton",
    // No pg-boss retry: the next run five minutes later picks up whatever is still pending; a
    // rewarded referral is never picked again.
    retryLimit: 0,
    expireInSeconds: 600,
    deleteAfterSeconds: 24 * 3600,
  },
  [OWNER_ALERTS_QUEUE]: {
    policy: "singleton",
    // Like the renewal sync: one retry after 5 minutes; the sync is idempotent (one open row per condition).
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [OWNER_WEEKLY_SUMMARY_QUEUE]: {
    policy: "singleton",
    // No pg-boss retry: the next run five minutes later asks again (a late worker catches up the same day; the unique key
    // on the message row makes a repeat harmless).
    retryLimit: 0,
    expireInSeconds: 600,
    deleteAfterSeconds: 24 * 3600,
  },
  [SCHEDULE_NOTICES_QUEUE]: {
    policy: "singleton",
    // No pg-boss retry: the next run a minute later gathers whatever is still ungathered (the
    // collection and the message idempotency key make a repeat harmless).
    retryLimit: 0,
    expireInSeconds: 300,
    deleteAfterSeconds: 24 * 3600,
  },
  [USAGE_COUNT_QUEUE]: {
    policy: "singleton",
    // Like the renewal sync: one retry after 5 minutes; the recalculation is idempotent.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [USAGE_RECALCULATE_QUEUE]: {
    policy: "standard",
    // Re-run by hand: a failed manual job is not retried behind the operator's back.
    retryLimit: 0,
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [SIGNED_OUT_CLEANUP_QUEUE]: {
    policy: "singleton",
    // The next run an hour later deletes whatever is left; the delete is idempotent.
    retryLimit: 0,
    expireInSeconds: 300,
    deleteAfterSeconds: 24 * 3600,
  },
  [DATA_EXPORT_BUILD_QUEUE]: {
    // One job per export (singleton key = the export id): the sweep of a lost job is the owner
    // asking again once the stuck export is failed by the cleanup job.
    policy: "stately",
    retryLimit: 2,
    retryDelay: 60,
    retryBackoff: true,
    // The ZIP is built in memory in one run; allow it half an hour.
    expireInSeconds: 1800,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [DATA_EXPORT_CLEANUP_QUEUE]: {
    policy: "singleton",
    // The next run an hour later does the same work; the cleanup is idempotent.
    retryLimit: 0,
    expireInSeconds: 600,
    deleteAfterSeconds: 24 * 3600,
  },
  [INBOUND_PROCESS_QUEUE]: {
    policy: "stately",
    // The sweep sends a new job for messages left `received`, at most INBOUND_MESSAGE_MAX_ATTEMPTS times each.
    retryLimit: 0,
    expireInSeconds: 120,
    deleteAfterSeconds: 24 * 3600,
  },
  [ABSENCE_SWEEP_QUEUE]: {
    policy: "singleton",
    // The next run a minute later does the same work.
    retryLimit: 0,
    expireInSeconds: 300,
    deleteAfterSeconds: 24 * 3600,
  },
  [ZALO_INVITES_QUEUE]: {
    policy: "singleton",
    // No pg-boss retry: the next run ten minutes later asks again, and a parent is listed only until one is filed.
    retryLimit: 0,
    expireInSeconds: 600,
    deleteAfterSeconds: 24 * 3600,
  },
  [ZALO_CODE_CLEANUP_QUEUE]: {
    policy: "singleton",
    // Like the renewal sync: one retry after 5 minutes; the delete is idempotent.
    retryLimit: 1,
    retryDelay: 300,
    expireInSeconds: 600,
    deleteAfterSeconds: 7 * 24 * 3600,
  },
  [QUEUE_ALERTS_QUEUE]: {
    policy: "singleton",
    // The next run five minutes later checks again; a retry would only repeat the same reading.
    retryLimit: 0,
    expireInSeconds: 120,
    deleteAfterSeconds: 24 * 3600,
  },
} as const satisfies Record<string, Omit<Queue, "name">>;

/**
 * The only payload of a delivery job (ADR 0006 §4, ADR 0011 §1): ids, never names, phones, text
 * or amounts, because pg-boss keeps payloads in its tables (no RLS) and archive. Strict: a job
 * with any other key is refused by the worker, and the db tests check every stored job.
 */
export const DELIVER_PAYLOAD_KEYS = ["tenantId", "messageId"] as const;
export const deliverPayloadSchema = z.object({ tenantId: z.uuid(), messageId: z.uuid() }).strict();
export type DeliverPayload = z.infer<typeof deliverPayloadSchema>;

/** Builds the payload; throws for anything but two uuids. */
export function deliverPayload(tenantId: string, messageId: string): DeliverPayload {
  return deliverPayloadSchema.parse({ tenantId, messageId });
}

/** Reads a job's data; null when it is not exactly `{ tenantId, messageId }`. */
export function parseDeliverPayload(data: unknown): DeliverPayload | null {
  const r = deliverPayloadSchema.safeParse(data);
  return r.success ? r.data : null;
}

/** The only payload of a staff email job (ADR 0011 §9): ids only, strict like the family one. */
export const STAFF_MESSAGE_PAYLOAD_KEYS = ["tenantId", "staffMessageId"] as const;
export const staffMessagePayloadSchema = z.object({ tenantId: z.uuid(), staffMessageId: z.uuid() }).strict();
export type StaffMessagePayload = z.infer<typeof staffMessagePayloadSchema>;

/** Builds the payload; throws for anything but two uuids. */
export function staffMessagePayload(tenantId: string, staffMessageId: string): StaffMessagePayload {
  return staffMessagePayloadSchema.parse({ tenantId, staffMessageId });
}

/** Reads a job's data; null when it is not exactly `{ tenantId, staffMessageId }`. */
export function parseStaffMessagePayload(data: unknown): StaffMessagePayload | null {
  const r = staffMessagePayloadSchema.safeParse(data);
  return r.success ? r.data : null;
}
