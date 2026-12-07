# 0001 – Hosting

**Status:** Proposed (not decided). Only the owner can change this to Accepted.

## Context

Multi-tenant web app for language centers in Vietnam. Data includes children's and parents' personal data. Users are in Vietnam, mostly on phones. A background worker is needed for messaging and scheduled jobs.

## Current starting point

Staging is built first on **Microsoft Azure, Malaysia West (Kuala Lumpur)**. This is a starting point, not a production decision.

## Options under consideration for production

| | Azure Malaysia | Vietnamese cloud with managed Postgres | Vercel + Singapore database |
|---|---|---|---|
| Data location | Malaysia | Vietnam | Singapore |
| Latency from Vietnam | Good | Best | Good |
| Undersea cable outages | Affected | Not affected for local users | Affected |
| Ops effort | Medium (managed services) | Medium with managed DB | Low |
| Background worker | Easy | Easy | Needs a separate host |
| Cross-border data transfer formalities | Yes | No | Yes |

## Open questions that decide it

1. Legal: Vietnam's personal data rules for cross-border transfer of children's and parents' data (owner + lawyer).
2. Monthly cost at pilot size and at 10+ tenants.
3. Backup, restore and support quality of each provider.

## Rules until decided

- No real customer personal data in any cloud environment.
- Follow the portability rules in `.claude/agents/platform-engineer.md`.

## Log

- Staging on Azure Malaysia West chosen as starting point by the owner.
