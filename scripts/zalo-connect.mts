// The platform operator's tool to connect a center to its Zalo Official Account (issue #81, ADR 0020).
// Run with database access through the deploy environment (DATABASE_URL, the app role) and the
// credential key (CHANNEL_CREDENTIAL_KEY, from the secret store):
//   pnpm zalo:connect <center id> <Official Account id>      the refresh token comes on standard input
// The token is read from standard input only, never from an argument (arguments show in process lists
// and shell history) and is never printed. Connecting again replaces the tokens and makes a login that
// Zalo refused (`auth_failed`) active. Not part of the worker image's start command.
//   printf %s "$TOKEN" | pnpm zalo:connect 00000000-0000-4000-8000-000000000000 1234567890
import { ConnectInputError, connectZaloCenter } from "../src/lib/messaging/credentials/connect";
import { CredentialKeyError, createCredentialCipher } from "../src/lib/messaging/credentials/cipher";
import { createCredentialStore } from "../src/lib/messaging/credentials/store";

const [tenantId, accountId, ...rest] = process.argv.slice(2);
if (!tenantId || !accountId || rest.length > 0) {
  console.error("Usage: pnpm zalo:connect <center id> <Official Account id>   (refresh token on standard input)");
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
  await connectZaloCenter({ tenantId, accountId, refreshToken }, { cipher, store: createCredentialStore() });
  console.log(`connected center ${tenantId} to Official Account ${accountId}`);
  process.exit(0);
} catch (e) {
  // Never print an error's own message when it could come from the database: class only.
  if (e instanceof ConnectInputError || e instanceof CredentialKeyError) console.error(e.message);
  else console.error(`could not connect (${e instanceof Error ? e.constructor.name : typeof e}); is the center id right and active?`);
  process.exit(1);
}
