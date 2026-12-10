// Alert adapter (issue #183 AC3, AC5, ADR 0016). An alert names a runbook step and carries
// counts and ages only: never names, phone numbers or message text. Drivers: `log` (default,
// a JSON line on stdout) and `webhook` (POST JSON to ALERT_WEBHOOK_URL; the `text` field makes
// it readable in chat tools that accept a plain `text` payload). Sending never throws.
import { postJson, type Fetch } from "./http-sink";
import { runbookLink, type RunbookStep } from "./runbook";

export type Alert = {
  kind: "alert";
  at: string;
  /** Stable key for de-duplication: `failed-messages:<tenantId>`, `queue-backlog`. */
  key: string;
  step: RunbookStep;
  severity: "warning" | "critical";
  summary: string;
  tenantId?: string;
  /** Numbers only. */
  values: Record<string, number>;
  runbook: string;
};

export interface AlertSender {
  send(alert: Alert): Promise<void>;
}

export function logAlertSender(write: (line: string) => void = (l) => console.error(l)): AlertSender {
  return { async send(alert) { write(JSON.stringify({ level: "alert", ...alert })); } };
}

export function webhookAlertSender(url: string, fetchImpl: Fetch = fetch, fallback: (line: string) => void = (l) => console.error(l)): AlertSender {
  return {
    async send(alert) {
      const ok = await postJson(url, { text: `[iem] ${alert.severity.toUpperCase()}: ${alert.summary} Runbook: ${alert.runbook}`, alert }, fetchImpl);
      if (!ok) fallback(JSON.stringify({ level: "alert", sender: "webhook_failed", ...alert }));
    },
  };
}

export type AlertConfig = { ALERT_CHANNEL: "log" | "webhook"; ALERT_WEBHOOK_URL?: string; RUNBOOK_BASE_URL?: string };

export function createAlertSender(config: Pick<AlertConfig, "ALERT_CHANNEL" | "ALERT_WEBHOOK_URL">, fetchImpl?: Fetch): AlertSender {
  if (config.ALERT_CHANNEL === "webhook" && config.ALERT_WEBHOOK_URL) return webhookAlertSender(config.ALERT_WEBHOOK_URL, fetchImpl);
  return logAlertSender();
}

export function buildAlert(
  input: { key: string; step: RunbookStep; severity?: Alert["severity"]; summary: string; tenantId?: string; values: Record<string, number> },
  runbookBase?: string,
  now: Date = new Date(),
): Alert {
  return {
    kind: "alert",
    at: now.toISOString(),
    key: input.key,
    step: input.step,
    severity: input.severity ?? "warning",
    summary: input.summary,
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    values: input.values,
    runbook: runbookLink(input.step, runbookBase),
  };
}

/**
 * Wraps a sender so the same alert key is not sent again within `cooldownMs` (per process). A
 * failing sender does not start the cooldown, so the next run tries again.
 */
export function withCooldown(sender: AlertSender, cooldownMs: number, clock: () => number = Date.now): AlertSender {
  const last = new Map<string, number>();
  return {
    async send(alert) {
      const now = clock();
      const prev = last.get(alert.key);
      if (prev !== undefined && now - prev < cooldownMs) return;
      await sender.send(alert);
      last.set(alert.key, now);
    },
  };
}
