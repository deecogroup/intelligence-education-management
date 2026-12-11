// Argument parsing of `pnpm usage` (issue #182). Pure, so it is unit-tested; scripts/usage.mts runs it.
export type UsageCommand =
  | { command: "report"; months: number }
  | { command: "recalculate"; month: string; tenantId: string | null };

export class UsageUsageError extends Error {}

export const USAGE_HELP = `Usage:
  pnpm usage report [--months 12]                       CSV of active students per center, branch and month (stdout)
  pnpm usage recalculate --month YYYY-MM [--tenant <uuid>]   queue a recalculation of one month (every active center without --tenant)`;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_REPORT_MONTHS = 60;

function flags(args: readonly string[], allowed: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = a.indexOf("=");
    const name = eq === -1 ? a : a.slice(0, eq);
    if (!name.startsWith("--") || !allowed.includes(name.slice(2))) throw new UsageUsageError(`unknown argument: ${name}`);
    const value = eq === -1 ? args[++i] : a.slice(eq + 1);
    if (value === undefined || value.startsWith("--")) throw new UsageUsageError(`${name} needs a value`);
    if (out.has(name.slice(2))) throw new UsageUsageError(`${name} given twice`);
    out.set(name.slice(2), value);
  }
  return out;
}

/** `report [--months N]` or `recalculate --month YYYY-MM [--tenant uuid]`; anything else throws UsageUsageError. */
export function parseUsageArgs(argv: readonly string[]): UsageCommand {
  const [command, ...rest] = argv;
  if (command === "report") {
    const f = flags(rest, ["months"]);
    const raw = f.get("months") ?? "12";
    const months = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(months) || months < 1 || months > MAX_REPORT_MONTHS) throw new UsageUsageError(`--months must be 1 to ${MAX_REPORT_MONTHS}`);
    return { command, months };
  }
  if (command === "recalculate") {
    const f = flags(rest, ["month", "tenant"]);
    const month = f.get("month");
    if (!month || !MONTH.test(month)) throw new UsageUsageError("--month YYYY-MM is required");
    const tenant = f.get("tenant");
    if (tenant !== undefined && !UUID.test(tenant)) throw new UsageUsageError("--tenant must be a uuid");
    return { command, month, tenantId: tenant ?? null };
  }
  throw new UsageUsageError(command ? `unknown command: ${command}` : "a command is required");
}
