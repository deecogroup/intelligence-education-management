# Architecture

## Azure (staging, Malaysia West)

![Azure architecture](azure-architecture.png)

Editable source: [`azure-architecture.svg`](azure-architecture.svg).

This is the staging starting point from `docs/decisions/0001-hosting.md` and the Azure mapping in
`.claude/agents/platform-engineer.md`. Production hosting is not decided; update the diagram when it is.

- **Entry:** one wildcard address per center goes to a single app. The certificate approach (Key Vault certificate or front proxy) is still to be confirmed.
- **Container Apps (private network):** web app (Next.js), migration job (runs at each deploy), worker (message queue, reminders, payroll and commission jobs).
- **Data (no public access):** PostgreSQL Flexible Server with row-level security by center and point-in-time restore; Blob Storage with private containers. A weekly database copy is kept in a separate storage account or location.
- **Platform services:** Key Vault (secrets as environment variables), Azure Monitor (alerts, health checks) plus Sentry or OpenTelemetry for errors, so monitoring is not tied to one provider, Container Registry (images).
- **Outside Azure:** Zalo, SMS and email providers (sent by the worker); GitHub Actions builds and deploys, never by hand.
