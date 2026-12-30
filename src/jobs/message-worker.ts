// The message queue worker process (issue #80, ADR 0011 §1, §7). Started by `pnpm worker`
// (scripts/worker.mts) and the `worker` image stage. Connects as the app role (DATABASE_URL),
// starts pg-boss with its migration off (the migrate step owns the `pgboss` schema), and runs:
//   - message.deliver: one job per message, `{ tenantId, messageId }` only (deliver.ts);
//   - message.sweep: every minute, per active tenant, a new job for due messages that lost
//     theirs, and `failed` / send_unknown for rows stuck in `sending` (sweep.ts, ADR 0011 §8a);
//   - staff_message.deliver: one job per staff email, `{ tenantId, staffMessageId }` only; swept by
//     message.sweep too (staff-message/deliver.ts, issue #178);
//   - tuition.overdue_sync: daily, per active tenant, opens and closes overdue follow-up tasks
//     (overdue-sync.ts, issue #118);
//   - makeup.expire: daily at 00:40, per active tenant, expires available make-up credits past
//     their date (makeup-expiry.ts, issue #125);
//   - tuition.reminders: daily, per active tenant, files the payment and overdue reminders that are
//     due today (tuition-reminders.ts, issue #119);
//   - homework.reminders: every five minutes, per active tenant, files the homework reminders
//     that are due now (homework-reminders.ts, issue #129);
//   - renewal.reminders: daily after renewal.sync, per active tenant, files the renewal reminders
//     that are due today (renewal-reminders.ts, issue #128);
//   - renewal.sync: daily, per active tenant, creates due renewals and their follow-up tasks and
//     closes, reopens and renews them (renewal-sync.ts, issue #127);
//   - commission.accrue: every five minutes, per active tenant, turns pending commission accrual
//     requests into commission lines (commission-accrual.ts, issue #117);
//   - usage.count: daily at 01:15, per active tenant, recalculates the active-student counts per
//     branch for the previous and the current month (usage-count.ts, issue #182); usage.recalculate:
//     the manual job of `pnpm usage recalculate`, `{ month, tenantId }` only;
//   - referral.reward: every five minutes, only while FEATURE_REFERRALS is on, rewards the recorded referrals
//     whose referred student has paid for the first time (referral-reward.ts, issue #149);
//   - owner.alerts: daily at 06:30 Vietnam time, only while FEATURE_OWNER_ALERTS is on, per active tenant measures each
//     branch, applies the center's alert thresholds and opens, refreshes or clears the owner alerts (owner-alerts.ts,
//     issue #161);
//   - owner.weekly_summary: every five minutes, only while FEATURE_WEEKLY_SUMMARY is on, per active tenant files the weekly
//     summary email of each active owner when the center's day and time have come (weekly-summary.ts, issue #162);
//   - schedule.notices: every minute, per active tenant, gathers closed windows of schedule changes
//     into notices and files one schedule_change message per affected student (schedule-notices.ts,
//     issue #139; off unless FEATURE_SCHEDULE_MESSAGES=on);
//   - inbound.process: one job per parent, `{ tenantId, guardianId }` only: reads what the parent wrote on Zalo and
//     records an absence, asks, or hands over (features/absence-messages, issue #136); absence.sweep: every minute, per
//     active tenant, sends lost jobs again and hands unanswered questions to staff. Both only while
//     FEATURE_ABSENCE_MESSAGES is on;
//   - data_export.build: one job per owner's data export, `{ tenantId, exportId, requestedBy }` only
//     (data-export.ts, issue #181); data_export.cleanup: hourly, per active tenant, deletes expired
//     exports' files and fails exports stuck for over 6 hours;
//   - zalo.invites: every ten minutes, only while FEATURE_ZALO_LINKING is on, per active tenant files the one
//     invitation to follow the center on Zalo for the parents who are due; zalo.code_cleanup: daily, also with the
//     switch off, deletes link codes over 30 days old (zalo-invites.ts, issue #137, ADR 0029);
//   - auth.signed_out_cleanup: hourly, deletes the ended windows of the per-IP sign-in counters
//     across centers (db/platform.ts, issue #361) and of the per-user request counters (#575);
//   - ops.queue_alerts: every five minutes, alerts on failed messages and a delivery backlog
//     (queue-alerts.ts, issue #183). Errors go through the error reporter (ERROR_REPORTER).
// Channels: MESSAGE_CHANNEL (fake, or the Zalo Official Account channel of #81, ADR 0020; real SMS
// does not exist yet). A refused Zalo login raises `channel-auth-failed:<tenantId>`; the minute
// sweep also keeps each center's Zalo login alive.
import { PgBoss, type Job, type JobWithMetadata } from "pg-boss";
import { cleanSignedOutIpHits, cleanUserRequestHits, listActiveTenantIds } from "@/db/platform";
import { env } from "@/lib/env";
import { processInboundMessages, sweepAbsenceConversations } from "@/features/absence-messages/service";
import { createAbsenceAi } from "@/lib/ai/absence/provider";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { buildChannelSet, type ChannelSet, type QueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage } from "@/lib/messaging/queue/deliver";
import { appBossOptions, bossJobSender } from "@/lib/messaging/queue/jobs";
import {
  ABSENCE_SWEEP_CRON,
  ABSENCE_SWEEP_QUEUE,
  INBOUND_PROCESS_QUEUE,
  parseInboundProcessPayload,
  COMMISSION_ACCRUAL_CRON,
  COMMISSION_ACCRUAL_QUEUE,
  OWNER_ALERTS_CRON,
  OWNER_ALERTS_QUEUE,
  OWNER_ALERTS_TZ,
  OWNER_WEEKLY_SUMMARY_CRON,
  OWNER_WEEKLY_SUMMARY_QUEUE,
  REFERRAL_REWARD_CRON,
  REFERRAL_REWARD_QUEUE,
  DATA_EXPORT_BUILD_QUEUE,
  DATA_EXPORT_CLEANUP_CRON,
  DATA_EXPORT_CLEANUP_QUEUE,
  DELIVER_QUEUE,
  HOMEWORK_REMINDERS_CRON,
  HOMEWORK_REMINDERS_QUEUE,
  QUEUE_ALERTS_CRON,
  QUEUE_ALERTS_QUEUE,
  MAKEUP_EXPIRE_CRON,
  MAKEUP_EXPIRE_QUEUE,
  MAKEUP_EXPIRE_TZ,
  OVERDUE_SYNC_CRON,
  OVERDUE_SYNC_QUEUE,
  OVERDUE_SYNC_TZ,
  RENEWAL_REMINDERS_CRON,
  RENEWAL_REMINDERS_QUEUE,
  RENEWAL_REMINDERS_TZ,
  RENEWAL_SYNC_CRON,
  RENEWAL_SYNC_QUEUE,
  RENEWAL_SYNC_TZ,
  TUITION_REMINDERS_CRON,
  TUITION_REMINDERS_QUEUE,
  TUITION_REMINDERS_TZ,
  SCHEDULE_NOTICES_CRON,
  SCHEDULE_NOTICES_QUEUE,
  SIGNED_OUT_CLEANUP_CRON,
  SIGNED_OUT_CLEANUP_QUEUE,
  SWEEP_CRON,
  STAFF_MESSAGE_DELIVER_QUEUE,
  SWEEP_QUEUE,
  USAGE_COUNT_CRON,
  USAGE_COUNT_QUEUE,
  USAGE_COUNT_TZ,
  USAGE_RECALCULATE_QUEUE,
  ZALO_CODE_CLEANUP_CRON,
  ZALO_CODE_CLEANUP_QUEUE,
  ZALO_CODE_CLEANUP_TZ,
  ZALO_INVITES_CRON,
  ZALO_INVITES_QUEUE,
  parseDataExportPayload,
  parseDeliverPayload,
  parseStaffMessagePayload,
  parseUsageRecalculatePayload,
} from "@/lib/messaging/queue/queues";
import { deliverStaffMessage } from "@/lib/messaging/staff-message/deliver";
import { bossStaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { markStaffSendUnknown, sweepStaffMessages } from "@/lib/messaging/staff-message/sweep";
import { registerStaffLinkMinters } from "./staff-link-minters";
import { buildAlert, createAlertSender, withCooldown, type AlertSender } from "@/lib/observability/alerts";
import { buildErrorEvent, reportError } from "@/lib/observability/error-reporter";
import { runQueueAlerts, thresholdsFromEnv } from "./queue-alerts";
import { buildDataExport, cleanupDataExports } from "./data-export";
import { accrueCommissionTenants } from "./commission-accrual";
import { expireMakeupTenants } from "./makeup-expiry";
import { syncOverdueTenants } from "./overdue-sync";
import { homeworkRemindersTenant, homeworkRemindersTenants } from "./homework-reminders";
import { renewalRemindersTenant, renewalRemindersTenants } from "./renewal-reminders";
import { syncRenewalTenants } from "./renewal-sync";
import { tuitionRemindersTenant, tuitionRemindersTenants } from "./tuition-reminders";
import { ownerAlertsJobEnabled, ownerAlertsTenants } from "./owner-alerts";
import { registerWeeklySummaryRenderer, weeklySummaryJobEnabled, weeklySummaryTenants } from "./weekly-summary";
import { referralRewardJobEnabled, rewardReferralsTenants } from "./referral-reward";
import { scheduleNoticesTenant, scheduleNoticesTenants } from "./schedule-notices";
import { countUsageTenants, recalculateUsageTenants } from "./usage-count";
import { zaloCodeCleanupTenants, zaloInvitesJobEnabled, zaloInvitesTenant, zaloInvitesTenants } from "./zalo-invites";
import { markSendUnknown, sweepTenant, sweepTenants } from "@/lib/messaging/queue/sweep";

export type MessageWorker = { boss: PgBoss; stop: () => Promise<void> };

export type MessageWorkerOptions = {
  connectionString?: string;
  channels?: QueueChannel[];
  /** Parallel delivery jobs in this process. */
  concurrency?: number;
  log?: (line: string) => void;
  /** Where alerts go; default from ALERT_CHANNEL, with a cooldown (ALERT_COOLDOWN_MINUTES). */
  alertSender?: AlertSender;
};

export async function startMessageWorker(options: MessageWorkerOptions = {}): Promise<MessageWorker> {
  const config = env();
  const url = options.connectionString ?? config.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (the worker connects as the app role)");
  const log = options.log ?? ((line: string) => console.log(line));
  const channelSet: ChannelSet = options.channels ? { channels: options.channels } : buildChannelSet(config, { log });
  const channels = channelSet.channels;
  const keepAlive = channelSet.keepAlive;

  const boss = new PgBoss({ ...appBossOptions(url), instanceName: "message-worker" });
  // A database error message carries SQL and parameters: log the class and code only (ADR 0016).
  boss.on("error", (e: Error) => {
    const ev = buildErrorEvent(e, { source: "worker", job: "pg-boss" });
    log(`pg-boss error: ${ev.errorClass}${ev.code ? ` ${ev.code}` : ""}`);
    void reportError(e, { source: "worker", job: "pg-boss" }, config);
  });
  // Every handler error is reported (scrubbed, no payload) and rethrown so pg-boss keeps its retry rules.
  const reported = <A extends unknown[], R>(job: string, fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args);
      } catch (e) {
        await reportError(e, { source: "worker", job }, config);
        throw e;
      }
    };
  const sender = options.alertSender ?? withCooldown(createAlertSender(config), config.ALERT_COOLDOWN_MINUTES * 60_000);
  // Ids and a code only: no names, numbers or text (ADR 0016). One alert per center and kind (the cooldown).
  const raiseChannelAlert = (kind: "channel_auth_failed" | "channel_balance", tenantId: string) =>
    sender
      .send(
        buildAlert(
          kind === "channel_auth_failed"
            ? { key: `channel-auth-failed:${tenantId}`, step: "channel-auth-failed", severity: "critical", summary: "A center's Zalo login is refused: its family messages are failing.", tenantId, values: {} }
            : { key: `channel-balance:${tenantId}`, step: "channel-balance", summary: "A center's Zalo balance or daily quota is used up.", tenantId, values: {} },
          config.RUNBOOK_BASE_URL,
        ),
      )
      .catch(() => undefined);
  await boss.start();
  const jobs = bossJobSender(() => boss);
  const staffJobs = bossStaffJobSender(() => boss);
  registerStaffLinkMinters();
  registerWeeklySummaryRenderer();

  await boss.work(DELIVER_QUEUE, { localConcurrency: options.concurrency ?? 4 }, reported(DELIVER_QUEUE, async ([job]: Job[]) => {
    const payload = parseDeliverPayload(job.data);
    if (!payload) {
      // Never log the data: a malformed job is dropped, not retried.
      log(`message.deliver: job ${job.id} refused (payload is not { tenantId, messageId })`);
      return;
    }
    const outcome = await deliverMessage(payload, {
      channels,
      jobs,
      onChannelAlert: ({ kind, tenantId }) => void raiseChannelAlert(kind, tenantId),
      onUnexpectedError: (name) => log(`message.deliver: ${payload.messageId} unexpected error (${name}), recorded as an attempt`),
    });
    log(`message.deliver: ${payload.messageId} ${outcome}`);
  }));

  await boss.work(STAFF_MESSAGE_DELIVER_QUEUE, { localConcurrency: 2 }, reported(STAFF_MESSAGE_DELIVER_QUEUE, async ([job]: Job[]) => {
    const payload = parseStaffMessagePayload(job.data);
    if (!payload) {
      log(`staff_message.deliver: job ${job.id} refused (payload is not { tenantId, staffMessageId })`);
      return;
    }
    const outcome = await deliverStaffMessage(payload, {
      jobs: staffJobs,
      onUnexpectedError: (name, e) => {
        log(`staff_message.deliver: ${payload.staffMessageId} unexpected error (${name}), recorded as an attempt`);
        // The reporter scrubs the error and gets no payload, address or text.
        void reportError(e, { source: "worker", job: STAFF_MESSAGE_DELIVER_QUEUE }, config);
      },
    });
    log(`staff_message.deliver: ${payload.staffMessageId} ${outcome}`);
  }));

  await boss.work(SWEEP_QUEUE, reported(SWEEP_QUEUE, async () => {
    const total = await sweepTenants(
      await listActiveTenantIds(),
      async (tenantId) => {
        const sent = await sweepTenant(tenantId, { jobs });
        // After the due jobs, in its own transaction: a bad setting does not stop the re-queueing.
        const unknown = await markSendUnknown(tenantId, {});
        if (unknown > 0) log(`message.sweep: tenant ${tenantId}: ${unknown} message(s) stuck in sending marked send_unknown`);
        if (keepAlive) {
          // Its own try: a Zalo problem must not stop the re-queueing of this center's messages.
          try {
            const kept = await keepAlive(tenantId);
            if (kept === "refreshed") log(`message.sweep: tenant ${tenantId}: Zalo login refreshed (keep-alive)`);
            if (kept === "failed") log(`message.sweep: tenant ${tenantId}: Zalo keep-alive refresh failed, will try again`);
            if (kept === "channel_auth_failed") {
              log(`message.sweep: tenant ${tenantId}: Zalo keep-alive refresh refused`);
              await raiseChannelAlert("channel_auth_failed", tenantId);
            }
          } catch (e) {
            log(`message.sweep: tenant ${tenantId}: Zalo keep-alive failed (${e instanceof Error ? e.constructor.name : typeof e})`);
          }
        }
        const staffSent = await sweepStaffMessages(tenantId, { jobs: staffJobs });
        const staffUnknown = await markStaffSendUnknown(tenantId, {});
        if (staffUnknown > 0) log(`message.sweep: tenant ${tenantId}: ${staffUnknown} staff message(s) stuck in sending marked send_unknown`);
        return sent + staffSent;
      },
      (tenantId, name) => log(`message.sweep: tenant ${tenantId} failed (${name}), next tenant`),
    );
    if (total > 0) log(`message.sweep: ${total} due message(s) re-queued`);
  }));
  await boss.schedule(SWEEP_QUEUE, SWEEP_CRON);

  // Daily overdue sync (issue #118): follow-up tasks for newly overdue enrolments, closed when paid.
  await boss.work(OVERDUE_SYNC_QUEUE, reported(OVERDUE_SYNC_QUEUE, async () => {
    const total = await syncOverdueTenants(await listActiveTenantIds(), (tenantId, name) =>
      log(`tuition.overdue_sync: tenant ${tenantId} failed (${name}), next tenant`),
    );
    log(`tuition.overdue_sync: ${total.created} task(s) opened, ${total.closed} closed, ${total.escalated} escalated`);
  }));
  await boss.schedule(OVERDUE_SYNC_QUEUE, OVERDUE_SYNC_CRON, null, { tz: OVERDUE_SYNC_TZ });

  // Daily tuition reminders (issue #119): after the overdue sync, files the day's reminders.
  await boss.work(TUITION_REMINDERS_QUEUE, reported(TUITION_REMINDERS_QUEUE, async () => {
    const total = await tuitionRemindersTenants(
      await listActiveTenantIds(),
      (tenantId, name) => log(`tuition.reminders: tenant ${tenantId} failed (${name}), next tenant`),
      (tenantId) => tuitionRemindersTenant(tenantId, { jobs }),
    );
    log(`tuition.reminders: ${total.due} due, ${total.filed} message(s) filed`);
  }));
  await boss.schedule(TUITION_REMINDERS_QUEUE, TUITION_REMINDERS_CRON, null, { tz: TUITION_REMINDERS_TZ });

  // Daily make-up credit expiry (issue #125): before the renewal sync, so sessions left are current.
  await boss.work(MAKEUP_EXPIRE_QUEUE, reported(MAKEUP_EXPIRE_QUEUE, async () => {
    const total = await expireMakeupTenants(await listActiveTenantIds(), (tenantId, name) =>
      log(`makeup.expire: tenant ${tenantId} failed (${name}), next tenant`),
    );
    log(`makeup.expire: ${total} credit(s) expired`);
  }));
  await boss.schedule(MAKEUP_EXPIRE_QUEUE, MAKEUP_EXPIRE_CRON, null, { tz: MAKEUP_EXPIRE_TZ });

  // Daily renewal sync (issue #127): due renewals and their follow-up tasks, as the system actor.
  await boss.work(RENEWAL_SYNC_QUEUE, reported(RENEWAL_SYNC_QUEUE, async () => {
    const total = await syncRenewalTenants(await listActiveTenantIds(), (tenantId, name) =>
      log(`renewal.sync: tenant ${tenantId} failed (${name}), next tenant`),
    );
    log(`renewal.sync: ${total.created} renewal(s) created, ${total.renewed} renewed, ${total.reopened} reopened, ${total.closed} closed, ${total.tasks} task(s) opened`);
  }));
  await boss.schedule(RENEWAL_SYNC_QUEUE, RENEWAL_SYNC_CRON, null, { tz: RENEWAL_SYNC_TZ });

  // Daily renewal reminders (issue #128): after the renewal sync, files the day's reminders.
  await boss.work(RENEWAL_REMINDERS_QUEUE, reported(RENEWAL_REMINDERS_QUEUE, async () => {
    const total = await renewalRemindersTenants(
      await listActiveTenantIds(),
      (tenantId, name) => log(`renewal.reminders: tenant ${tenantId} failed (${name}), next tenant`),
      (tenantId) => renewalRemindersTenant(tenantId, { jobs }),
    );
    log(`renewal.reminders: ${total.due} due, ${total.filed} message(s) filed`);
  }));
  await boss.schedule(RENEWAL_REMINDERS_QUEUE, RENEWAL_REMINDERS_CRON, null, { tz: RENEWAL_REMINDERS_TZ });

  // Active-student usage counts (issue #182): previous and current month per center, as the system actor.
  await boss.work(USAGE_COUNT_QUEUE, reported(USAGE_COUNT_QUEUE, async () => {
    const total = await countUsageTenants(await listActiveTenantIds(), (tenantId, name) =>
      log(`usage.count: tenant ${tenantId} failed (${name}), next tenant`),
    );
    log(`usage.count: ${total.tenants} center(s), ${total.months} month(s) recalculated, ${total.changedBranchRows} branch row(s) changed`);
  }));
  await boss.schedule(USAGE_COUNT_QUEUE, USAGE_COUNT_CRON, null, { tz: USAGE_COUNT_TZ });

  await boss.work(USAGE_RECALCULATE_QUEUE, reported(USAGE_RECALCULATE_QUEUE, async ([job]: Job[]) => {
    const payload = parseUsageRecalculatePayload(job.data);
    if (!payload) {
      // Never log the data: a malformed job is dropped, not retried.
      log(`usage.recalculate: job ${job.id} refused (payload is not { month, tenantId })`);
      return;
    }
    const tenantIds = payload.tenantId ? [payload.tenantId] : await listActiveTenantIds();
    const out = await recalculateUsageTenants(tenantIds, payload.month, (tenantId, name) =>
      log(`usage.recalculate: tenant ${tenantId} failed (${name}), next tenant`),
    );
    log(`usage.recalculate: ${payload.month}: ${out.recalculated} recalculated, ${out.skipped} skipped, ${out.refused} refused, ${out.failed} failed`);
  }));

  // Homework reminders (issue #129): every five minutes; the database decides per tenant who is due.
  await boss.work(HOMEWORK_REMINDERS_QUEUE, reported(HOMEWORK_REMINDERS_QUEUE, async () => {
    const total = await homeworkRemindersTenants(
      await listActiveTenantIds(),
      (tenantId, name) => log(`homework.reminders: tenant ${tenantId} failed (${name}), next tenant`),
      (tenantId) => homeworkRemindersTenant(tenantId, { jobs }),
    );
    if (total.due > 0) log(`homework.reminders: ${total.due} due, ${total.filed} message(s) filed`);
  }));
  await boss.schedule(HOMEWORK_REMINDERS_QUEUE, HOMEWORK_REMINDERS_CRON);

  // Commission accrual (issue #117): pending requests from payments, voids and refunds become lines.
  await boss.work(COMMISSION_ACCRUAL_QUEUE, reported(COMMISSION_ACCRUAL_QUEUE, async () => {
    const total = await accrueCommissionTenants(await listActiveTenantIds(), (tenantId, error) =>
      log(`commission.accrue: tenant ${tenantId} failed (${error}), next tenant`),
    );
    if (total.handled > 0) {
      log(`commission.accrue: ${total.handled} request(s) handled, ${total.accrued} accrued, ${total.unassigned} without a salesperson`);
    }
  }));
  await boss.schedule(COMMISSION_ACCRUAL_QUEUE, COMMISSION_ACCRUAL_CRON);

  // Referral rewards (issue #149): the referred student's first payment rewards the referring family.
  // Scheduled only while FEATURE_REFERRALS is on; the queue itself always exists (created with the others).
  if (referralRewardJobEnabled()) {
    await boss.work(REFERRAL_REWARD_QUEUE, reported(REFERRAL_REWARD_QUEUE, async () => {
      const total = await rewardReferralsTenants(await listActiveTenantIds(), (tenantId, error) =>
        log(`referral.reward: tenant ${tenantId} failed (${error}), next tenant`),
      );
      if (total.rewarded > 0) {
        log(`referral.reward: ${total.rewarded} referral(s) rewarded, ${total.discounts} with a voucher, ${total.unassigned} task(s) unassigned`);
      }
    }));
    await boss.schedule(REFERRAL_REWARD_QUEUE, REFERRAL_REWARD_CRON);
  } else {
    // pg-boss keeps schedules in the database: drop one left by an earlier start with the flag on, so
    // turning the flag off stops queuing jobs that no worker takes.
    await boss.unschedule(REFERRAL_REWARD_QUEUE);
  }

  // Owner alerts (issue #161): the daily check of every branch against the center's alert thresholds, 06:30 Vietnam time.
  // Scheduled only while FEATURE_OWNER_ALERTS is on; the queue itself always exists (created with the others).
  if (ownerAlertsJobEnabled()) {
    await boss.work(OWNER_ALERTS_QUEUE, reported(OWNER_ALERTS_QUEUE, async () => {
      const total = await ownerAlertsTenants(await listActiveTenantIds(), (tenantId, name) =>
        log(`owner.alerts: tenant ${tenantId} failed (${name}), next tenant`),
      );
      log(`owner.alerts: ${total.opened} opened, ${total.seen} still holding, ${total.cleared} cleared`);
    }));
    await boss.schedule(OWNER_ALERTS_QUEUE, OWNER_ALERTS_CRON, null, { tz: OWNER_ALERTS_TZ });
  } else {
    // pg-boss keeps schedules in the database: drop one left by an earlier start with the flag on.
    await boss.unschedule(OWNER_ALERTS_QUEUE);
  }

  // Weekly owner summary (issue #162): every five minutes, files the email of each center whose day and time have come.
  // Scheduled only while FEATURE_WEEKLY_SUMMARY is on; the queue itself always exists (created with the others).
  if (weeklySummaryJobEnabled()) {
    await boss.work(OWNER_WEEKLY_SUMMARY_QUEUE, reported(OWNER_WEEKLY_SUMMARY_QUEUE, async () => {
      const total = await weeklySummaryTenants(await listActiveTenantIds(), (tenantId, name) =>
        log(`owner.weekly_summary: tenant ${tenantId} failed (${name}), next tenant`),
      );
      if (total.filed > 0) log(`owner.weekly_summary: ${total.filed} summary email(s) filed`);
    }));
    await boss.schedule(OWNER_WEEKLY_SUMMARY_QUEUE, OWNER_WEEKLY_SUMMARY_CRON);
  } else {
    // pg-boss keeps schedules in the database: drop one left by an earlier start with the flag on.
    await boss.unschedule(OWNER_WEEKLY_SUMMARY_QUEUE);
  }

  // Parents' absence messages (issue #136, ADR 0030). While the flag is off nothing is read: the queues stay
  // empty and the sweep's schedule is dropped.
  if (absenceMessagesEnabled(config)) {
    const ai = createAbsenceAi(config);
    await boss.work(INBOUND_PROCESS_QUEUE, { localConcurrency: 2 }, async ([job]: Job[]) => {
      const payload = parseInboundProcessPayload(job.data);
      if (!payload) {
        log(`inbound.process: job ${job.id} refused (payload is not { tenantId, guardianId })`);
        return;
      }
      try {
        const outcome = await processInboundMessages(payload, { ai, jobs });
        log(`inbound.process: job ${job.id} tenant ${payload.tenantId} ${outcome}`);
      } catch (e) {
        await reportError(e, { source: "worker", job: INBOUND_PROCESS_QUEUE }, config);
        // pg-boss stores what is thrown, and a database error repeats the parent's words: a bare one instead.
        throw new Error("inbound.process failed");
      }
    });
    await boss.work(ABSENCE_SWEEP_QUEUE, reported(ABSENCE_SWEEP_QUEUE, async () => {
      for (const tenantId of await listActiveTenantIds()) {
        try {
          const out = await sweepAbsenceConversations(tenantId, { jobs });
          if (out.requeued > 0 || out.toReview > 0) {
            log(`absence.sweep: tenant ${tenantId}: ${out.requeued} job(s) sent again, ${out.toReview} unanswered to staff`);
          }
        } catch (e) {
          log(`absence.sweep: tenant ${tenantId} failed (${e instanceof Error ? e.constructor.name : typeof e}), next tenant`);
        }
      }
    }));
    await boss.schedule(ABSENCE_SWEEP_QUEUE, ABSENCE_SWEEP_CRON);
  } else {
    await boss.unschedule(ABSENCE_SWEEP_QUEUE);
  }

  // The one invitation to follow the center on Zalo (issue #137, ADR 0029 §7), only while FEATURE_ZALO_LINKING is on.
  if (zaloInvitesJobEnabled(config)) {
    await boss.work(ZALO_INVITES_QUEUE, reported(ZALO_INVITES_QUEUE, async () => {
      const total = await zaloInvitesTenants(
        await listActiveTenantIds(),
        (tenantId, name) => log(`zalo.invites: tenant ${tenantId} failed (${name}), next tenant`),
        (tenantId) => zaloInvitesTenant(tenantId, { jobs, channels }),
      );
      if (total.filed > 0) log(`zalo.invites: ${total.filed} invitation(s) filed`);
    }));
    await boss.schedule(ZALO_INVITES_QUEUE, ZALO_INVITES_CRON);
  } else {
    // pg-boss keeps schedules in the database: drop one left by an earlier start with the flag on.
    await boss.unschedule(ZALO_INVITES_QUEUE);
  }

  // Old link codes, and the Zalo ids they hold, are deleted daily, also with the switch off.
  await boss.work(ZALO_CODE_CLEANUP_QUEUE, reported(ZALO_CODE_CLEANUP_QUEUE, async () => {
    const total = await zaloCodeCleanupTenants(await listActiveTenantIds(), (tenantId, name) =>
      log(`zalo.code_cleanup: tenant ${tenantId} failed (${name}), next tenant`),
    );
    if (total > 0) log(`zalo.code_cleanup: ${total} old code(s) deleted`);
  }));
  await boss.schedule(ZALO_CODE_CLEANUP_QUEUE, ZALO_CODE_CLEANUP_CRON, null, { tz: ZALO_CODE_CLEANUP_TZ });

  // Schedule change notices (issue #139): closed windows become one message per affected student.
  await boss.work(SCHEDULE_NOTICES_QUEUE, reported(SCHEDULE_NOTICES_QUEUE, async () => {
    const total = await scheduleNoticesTenants(
      await listActiveTenantIds(),
      (tenantId, name) => log(`schedule.notices: tenant ${tenantId} failed (${name}), next tenant`),
      (tenantId) => scheduleNoticesTenant(tenantId, { jobs }),
    );
    if (total.messages > 0) log(`schedule.notices: ${total.notices} notice(s), ${total.messages} message(s) filed`);
  }));
  await boss.schedule(SCHEDULE_NOTICES_QUEUE, SCHEDULE_NOTICES_CRON);

  // Owner's data export (issue #181, ADR 0018): one job per export; retried twice, the last try fails it.
  await boss.work(DATA_EXPORT_BUILD_QUEUE, { includeMetadata: true }, reported(DATA_EXPORT_BUILD_QUEUE, async ([job]: JobWithMetadata[]) => {
    const payload = parseDataExportPayload(job.data);
    if (!payload) {
      // Never log the data: a malformed job is dropped, not retried.
      log(`data_export.build: job ${job.id} refused (payload is not { tenantId, exportId, requestedBy })`);
      return;
    }
    const outcome = await buildDataExport({}, payload, { lastAttempt: job.retryCount >= job.retryLimit });
    log(`data_export.build: ${payload.exportId} ${outcome}`);
  }));
  await boss.work(DATA_EXPORT_CLEANUP_QUEUE, reported(DATA_EXPORT_CLEANUP_QUEUE, async () => {
    const total = await cleanupDataExports(await listActiveTenantIds(), (tenantId, name) =>
      log(`data_export.cleanup: tenant ${tenantId} failed (${name}), next tenant`),
    );
    if (total.expired + total.failed > 0) log(`data_export.cleanup: ${total.expired} export(s) expired, ${total.failed} stuck export(s) failed`);
  }));
  await boss.schedule(DATA_EXPORT_CLEANUP_QUEUE, DATA_EXPORT_CLEANUP_CRON);

  // Per-IP counters across centers (issue #361, ADR 0017): ended windows deleted every hour.
  await boss.work(SIGNED_OUT_CLEANUP_QUEUE, reported(SIGNED_OUT_CLEANUP_QUEUE, async () => {
    const removed = await cleanSignedOutIpHits();
    if (removed > 0) log(`${SIGNED_OUT_CLEANUP_QUEUE}: ${removed} ended window(s) deleted`);
    // The per-user counters of heavy requests (#575, ADR 0021), same rule.
    const users = await cleanUserRequestHits();
    if (users > 0) log(`${SIGNED_OUT_CLEANUP_QUEUE}: ${users} ended user window(s) deleted`);
  }));
  await boss.schedule(SIGNED_OUT_CLEANUP_QUEUE, SIGNED_OUT_CLEANUP_CRON);

  // Queue alerts (issue #183): counts and ages only, through the alert adapter.
  await boss.work(QUEUE_ALERTS_QUEUE, reported(QUEUE_ALERTS_QUEUE, async () => {
    const raised = await runQueueAlerts(await listActiveTenantIds(), {
      sender,
      thresholds: thresholdsFromEnv(config),
      runbookBase: config.RUNBOOK_BASE_URL,
      onError: (what, name) => log(`${QUEUE_ALERTS_QUEUE}: ${what} check failed (${name})`),
    });
    if (raised > 0) log(`${QUEUE_ALERTS_QUEUE}: ${raised} alert(s) raised`);
  }));
  await boss.schedule(QUEUE_ALERTS_QUEUE, QUEUE_ALERTS_CRON);

  log(`message worker started (channels: ${channels.map((c) => `${c.name}/${c.route}`).join(", ") || "none"})`);
  return {
    boss,
    stop: () => boss.stop({ graceful: true, timeout: 20_000 }),
  };
}
