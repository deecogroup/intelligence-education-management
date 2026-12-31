// pnpm admin:account (ADR 0027 §2, docs/runbooks/support-access.md). Run by an operator with the
// database owner's connection; never part of an image and never run by the app.
import postgres from "postgres";
import {
  AdminAccountError,
  checkOtherDatabases,
  createAccount,
  disableAccount,
  HELP,
  listAccounts,
  parseAdminArgs,
  resetAccount,
  setupLink,
  unlockAccount,
} from "./admin-account-lib.mts";

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new AdminAccountError(`${name} is not set`);
  return value;
}

try {
  const parsed = parseAdminArgs(process.argv.slice(2));
  if (parsed.command === "check-databases") {
    const checks = await checkOtherDatabases(need("DATABASE_SUPPORT_URL"));
    for (const c of checks) console.log(`${c.database}: ${c.result}${c.code ? ` (${c.code})` : ""}`);
    const bad = checks.filter((c) => c.result !== "refused");
    if (bad.length > 0) {
      console.error(`FAILED: the support role is not shut out of ${bad.map((c) => c.database).join(", ")}. See docs/runbooks/support-access.md.`);
      process.exit(1);
    }
    console.log("OK: every other database refuses the support role.");
  } else {
    // Read before anything is created: a missing setting must not leave an account without its link.
    const rootDomain = parsed.command === "create" || parsed.command === "reset" ? need("APP_ROOT_DOMAIN") : "";
    const sql = postgres(need("DATABASE_OWNER_URL"), { max: 1, onnotice: () => {} });
    try {
      const printLink = (token: string) => {
        console.log("Setup link, shown once, valid 30 minutes. Give it to the person over a safe channel:");
        console.log(setupLink(rootDomain, token));
      };
      switch (parsed.command) {
        case "list":
          for (const a of await listAccounts(sql)) console.log(`${a.support_code}\t${a.status}\t${a.email}`);
          break;
        case "create": {
          const { supportCode, token } = await createAccount(sql, parsed.email, parsed.code);
          console.log(`Created ${supportCode}.`);
          printLink(token);
          break;
        }
        case "reset":
          printLink((await resetAccount(sql, parsed.email)).token);
          break;
        case "unlock":
          await unlockAccount(sql, parsed.email);
          console.log("Unlocked.");
          break;
        case "disable":
          await disableAccount(sql, parsed.email);
          console.log("Disabled. Sessions, visits and open requests of the account have ended.");
          break;
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
} catch (error) {
  if (!(error instanceof AdminAccountError)) throw error;
  console.error(`${error.message}\n\n${HELP}`);
  process.exit(2);
}
