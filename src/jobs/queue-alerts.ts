// Queue alerts (issue #183 AC3, ADR 0016), run by the worker every five minutes:
//   - failed-messages: a center has MORE than ALERT_FAILED_MESSAGES_THRESHOLD (default 20)
//     messages that ended `failed` within the last ALERT_FAILED_MESSAGES_WINDOW_MINUTES (60).
//     Counted per center with the system actor (row-level security applies); the alert carries
//     the center id and the count, never a name, phone or message text.
//   - queue-backlog: the oldest due delivery job has waited more than ALERT_QUEUE_BACKLOG_MINUTES
//     (default 15). Platform-wide: the pg-boss tables hold ids only.
// Alerts go through the alert adapter (src/lib/observability/alerts.ts) with a cooldown.
import { failedMessageCount, queueSnapshot } from "@/db/ops";
import { buildAlert, type Alert, type AlertSender } from "@/lib/observability/alerts";

export type QueueAlertThresholds = {
  failedMessages: number;
  failedWindowMinutes: number;
  backlogMinutes: number;
};

export const DEFAULT_QUEUE_ALERT_THRESHOLDS: QueueAlertThresholds = { failedMessages: 20, failedWindowMinutes: 60, backlogMinutes: 15 };

export function thresholdsFromEnv(e: {
  ALERT_FAILED_MESSAGES_THRESHOLD: number;
  ALERT_FAILED_MESSAGES_WINDOW_MINUTES: number;
  ALERT_QUEUE_BACKLOG_MINUTES: number;
}): QueueAlertThresholds {
  return {
    failedMessages: e.ALERT_FAILED_MESSAGES_THRESHOLD,
    failedWindowMinutes: e.ALERT_FAILED_MESSAGES_WINDOW_MINUTES,
    backlogMinutes: e.ALERT_QUEUE_BACKLOG_MINUTES,
  };
}

/** Pure decision: which alerts do these readings raise. Strictly MORE than the threshold. */
export function evaluateQueueAlerts(
  input: { failedByTenant: ReadonlyMap<string, number>; oldestPendingSeconds: number | null },
  t: QueueAlertThresholds,
  runbookBase?: string,
  now: Date = new Date(),
): Alert[] {
  const alerts: Alert[] = [];
  for (const [tenantId, count] of input.failedByTenant) {
    if (count > t.failedMessages) {
      alerts.push(
        buildAlert(
          {
            key: `failed-messages:${tenantId}`,
            step: "failed-messages",
            severity: "critical",
            tenantId,
            summary: `${count} messages failed in the last ${t.failedWindowMinutes} minutes (threshold ${t.failedMessages}).`,
            values: { failed: count, windowMinutes: t.failedWindowMinutes, threshold: t.failedMessages },
          },
          runbookBase,
          now,
        ),
      );
    }
  }
  const age = input.oldestPendingSeconds;
  if (age !== null && age > t.backlogMinutes * 60) {
    alerts.push(
      buildAlert(
        {
          key: "queue-backlog",
          step: "queue-backlog",
          severity: "critical",
          summary: `The oldest message job has waited ${Math.round(age / 60)} minutes (threshold ${t.backlogMinutes}).`,
          values: { oldestPendingSeconds: Math.round(age), thresholdMinutes: t.backlogMinutes },
        },
        runbookBase,
        now,
      ),
    );
  }
  return alerts;
}

export type QueueAlertDeps = {
  sender: AlertSender;
  thresholds: QueueAlertThresholds;
  runbookBase?: string;
  /** Test seams; the defaults read the database. */
  failedCount?: (tenantId: string, windowMinutes: number) => Promise<number>;
  oldestPending?: () => Promise<number | null>;
  onError?: (what: string, errorName: string) => void;
};

/** Reads the queue, evaluates the thresholds and sends the alerts; returns how many were raised. */
export async function runQueueAlerts(tenantIds: readonly string[], deps: QueueAlertDeps): Promise<number> {
  const failedCount = deps.failedCount ?? failedMessageCount;
  const failedByTenant = new Map<string, number>();
  for (const tenantId of tenantIds) {
    try {
      failedByTenant.set(tenantId, await failedCount(tenantId, deps.thresholds.failedWindowMinutes));
    } catch (e) {
      // One center failing must not hide the others; the class name only (messages may carry SQL values).
      deps.onError?.(`tenant ${tenantId}`, e instanceof Error ? e.name : "error");
    }
  }
  let oldestPendingSeconds: number | null = null;
  try {
    oldestPendingSeconds = await (deps.oldestPending ?? (async () => (await queueSnapshot()).oldestPendingSeconds))();
  } catch (e) {
    deps.onError?.("queue", e instanceof Error ? e.name : "error");
  }
  const alerts = evaluateQueueAlerts({ failedByTenant, oldestPendingSeconds }, deps.thresholds, deps.runbookBase);
  for (const alert of alerts) await deps.sender.send(alert);
  return alerts.length;
}
