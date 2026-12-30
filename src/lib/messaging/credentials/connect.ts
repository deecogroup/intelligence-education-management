// Connects a center to its Zalo Official Account (issue #81, ADR 0020 §2): stores the refresh token
// the owner's authorisation produced, encrypted, and makes the login `active`. The first send
// refreshes it into an access token. Another Official Account than the connected one needs `changeAccount`
// (ADR 0029 §5). Used by `pnpm zalo:connect`; nothing here prints a token.
import { credentialAad, type CredentialCipher } from "./cipher";
import { CREDENTIAL_CHANNEL, type CredentialStore } from "./store";

export class ConnectInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectInputError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function connectZaloCenter(
  input: { tenantId: string; accountId: string; refreshToken: string },
  deps: { cipher: CredentialCipher; store: CredentialStore; now?: () => Date },
  options: { changeAccount?: boolean } = {},
): Promise<{ linksEnded: number }> {
  if (!UUID.test(input.tenantId)) throw new ConnectInputError("the center id must be a UUID");
  // Postgres stores the id in lowercase and the worker decrypts with that form, so the
  // authenticated data must use it too.
  const tenantId = input.tenantId.toLowerCase();
  if (!ACCOUNT_ID.test(input.accountId)) throw new ConnectInputError("the Official Account id may only have letters, digits, - and _ (up to 64)");
  const token = input.refreshToken.trim();
  if (!token || /\s/.test(token)) throw new ConnectInputError("the refresh token on standard input is empty or has spaces inside");
  return deps.store.connect(
    tenantId,
    {
      accountId: input.accountId,
      refreshTokenEncrypted: deps.cipher.encrypt(token, credentialAad(tenantId, CREDENTIAL_CHANNEL, "refresh")),
      accessTokenEncrypted: null,
      accessTokenExpiresAt: null,
      now: (deps.now ?? (() => new Date()))(),
    },
    options,
  );
}
