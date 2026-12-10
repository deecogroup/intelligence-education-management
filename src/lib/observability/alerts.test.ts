import { describe, expect, it, vi } from "vitest";
import { buildAlert, logAlertSender, webhookAlertSender, withCooldown } from "./alerts";
import { runbookLink } from "./runbook";

const base = { key: "queue-backlog", step: "queue-backlog" as const, summary: "late", values: { n: 1 } };

describe("alerts", () => {
  it("links each alert to its runbook step", () => {
    expect(buildAlert(base).runbook).toBe("docs/runbooks/alerts.md#queue-backlog");
    expect(buildAlert({ ...base, step: "failed-messages" }, "https://x.test/r").runbook).toBe("https://x.test/r/docs/runbooks/alerts.md#failed-messages");
    expect(runbookLink("slow-requests")).toBe("docs/runbooks/alerts.md#slow-requests");
  });

  it("log driver writes a JSON line", async () => {
    const write = vi.fn();
    await logAlertSender(write).send(buildAlert(base));
    expect(JSON.parse(write.mock.calls[0][0])).toMatchObject({ level: "alert", step: "queue-backlog" });
  });

  it("webhook driver posts text with the runbook link and falls back to stdout", async () => {
    const ok = vi.fn().mockResolvedValue({ ok: true });
    await webhookAlertSender("https://h.test/x", ok).send(buildAlert(base));
    expect(JSON.parse(ok.mock.calls[0][1].body).text).toContain("docs/runbooks/alerts.md#queue-backlog");
    const fallback = vi.fn();
    await webhookAlertSender("https://h.test/x", vi.fn().mockResolvedValue({ ok: false }), fallback).send(buildAlert(base));
    expect(fallback).toHaveBeenCalledOnce();
  });

  it("does not repeat an alert within the cooldown, per key", async () => {
    let now = 0;
    const send = vi.fn().mockResolvedValue(undefined);
    const s = withCooldown({ send }, 60_000, () => now);
    await s.send(buildAlert(base));
    await s.send(buildAlert(base));
    await s.send(buildAlert({ ...base, key: "other" }));
    expect(send).toHaveBeenCalledTimes(2);
    now = 61_000;
    await s.send(buildAlert(base));
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("a failing sender does not start the cooldown", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(undefined);
    const s = withCooldown({ send }, 60_000);
    await expect(s.send(buildAlert(base))).rejects.toThrow();
    await s.send(buildAlert(base));
    expect(send).toHaveBeenCalledTimes(2);
  });
});
