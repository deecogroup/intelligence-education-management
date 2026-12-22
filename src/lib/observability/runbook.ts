// Runbook steps of docs/runbooks/alerts.md. Every alert carries the link of its step (#183 AC5).
export const RUNBOOK_FILE = "docs/runbooks/alerts.md";

export const RUNBOOK_STEPS = {
  "error-spike": "error-spike",
  "uptime-failure": "uptime-failure",
  "failed-messages": "failed-messages",
  "queue-backlog": "queue-backlog",
  "channel-auth-failed": "channel-auth-failed",
  "channel-balance": "channel-balance",
  "slow-requests": "slow-requests",
} as const;
export type RunbookStep = keyof typeof RUNBOOK_STEPS;

/** `<base>/docs/runbooks/alerts.md#step`; a repository-relative path when no base URL is set. */
export function runbookLink(step: RunbookStep, baseUrl?: string): string {
  const path = `${RUNBOOK_FILE}#${RUNBOOK_STEPS[step]}`;
  return baseUrl ? `${baseUrl.replace(/\/+$/, "")}/${path}` : path;
}
