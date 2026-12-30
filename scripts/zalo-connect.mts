// The platform operator's tool to connect a center to its Zalo Official Account (issue #81, ADR 0020).
// Run with database access through the deploy environment (DATABASE_URL, the app role) and the
// credential key (CHANNEL_CREDENTIAL_KEY, from the secret store):
//   pnpm zalo:connect <center id> <Official Account id>      the refresh token comes on standard input
// The token is read from standard input only, never from an argument (arguments show in process lists
// and shell history) and is never printed. Connecting again replaces the tokens and makes a login that
// Zalo refused (`auth_failed`) active. Not part of the worker image's start command.
//   printf %s "$TOKEN" | pnpm zalo:connect 00000000-0000-4000-8000-000000000000 1234567890
// Another Official Account id than the connected one ends every parent's link of the center (ADR 0029 §5),
// also when it is a typing mistake: the command then only shows the number of links and changes nothing.
// Run it again with --change-account to confirm.
import { ConnectInputError, connectZaloCenter } from "../src/lib/messaging/credentials/connect";
import { CredentialKeyError, createCredentialCipher } from "../src/lib/messaging/credentials/cipher";
import { AccountChangeNotConfirmedError, createCredentialStore } from "../src/lib/messaging/credentials/store";

const args = process.argv.slice(2);
const changeAccount = args.includes("--change-account");
const [tenantId, accountId, ...rest] = args.filter((a) => a !== "--change-account");
if (!tenantId || !accountId || rest.length > 0) {
  console.error("Usage: pnpm zalo:connect <center id> <Official Account id> [--change-account]   (refresh token on standard input)");
  process.exit(2);
}
if (process.stdin.isTTY) {
  console.error("Pipe the refresh token on standard input; it is not accepted as an argument.");
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(2);
}
const key = process.env.CHANNEL_CREDENTIAL_KEY;
if (!key) {
  console.error("CHANNEL_CREDENTIAL_KEY is not set");
  process.exit(2);
}

let refreshToken = "";
for await (const chunk of process.stdin) refreshToken += chunk.toString("utf8");

try {
  const cipher = createCredentialCipher(key, process.env.CHANNEL_CREDENTIAL_KEY_PREVIOUS || undefined);
  const { linksEnded } = await connectZaloCenter({ tenantId, accountId, refreshToken }, { cipher, store: createCredentialStore() }, { changeAccount });
  console.log(`connected center ${tenantId} to Official Account ${accountId}; parent links ended: ${linksEnded}`);
  process.exit(0);
} catch (e) {
  if (e instanceof AccountChangeNotConfirmedError) {
    console.error(
      `nothing changed: this center is connected to Official Account ${e.previousAccountId}, not ${accountId}. ` +
        `Changing it ends ${e.links} parent link(s) and every link code. Check the id, then run again with --change-account.`,
    );
    process.exit(3);
  }
  // Never print an error's own message when it could come from the database: class only.
  if (e instanceof ConnectInputError || e instanceof CredentialKeyError) console.error(e.message);
  else console.error(`could not connect (${e instanceof Error ? e.constructor.name : typeof e}); is the center id right and active?`);
  process.exit(1);
}
