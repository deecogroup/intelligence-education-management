// No server-only import: the worker runs under tsx outside Next, where server-only throws.
import { env, isDevLike, type Env } from "@/lib/env";
import { createFakeEmailChannel } from "./fake";
import { createSmtpEmailChannel } from "./smtp";
import type { EmailChannel } from "./types";

type EmailConfig = Pick<
  Env,
  | "EMAIL_DRIVER"
  | "EMAIL_FROM"
  | "EMAIL_SMTP_HOST"
  | "EMAIL_SMTP_PORT"
  | "EMAIL_SMTP_SECURE"
  | "EMAIL_SMTP_USER"
  | "EMAIL_SMTP_PASSWORD"
  | "DEPLOY_ENV"
>;

/**
 * The driver EMAIL_DRIVER selects, or null when email is not configured (production without a
 * driver: callers then record `channel_not_configured`). parseEnv has already refused `fake` in
 * production, `smtp` on staging and an incomplete SMTP configuration, so the server does not
 * start with them.
 */
export function getEmailChannel(config: EmailConfig = env()): EmailChannel | null {
  switch (config.EMAIL_DRIVER) {
    case null:
      return null;
    case "fake":
      return createFakeEmailChannel(isDevLike(config));
    case "smtp":
      if (!config.EMAIL_SMTP_HOST || !config.EMAIL_FROM) throw new Error("EMAIL_DRIVER=smtp needs EMAIL_SMTP_HOST and EMAIL_FROM");
      return createSmtpEmailChannel({
        host: config.EMAIL_SMTP_HOST,
        port: config.EMAIL_SMTP_PORT,
        secure: config.EMAIL_SMTP_SECURE,
        requireTls: !isDevLike(config),
        user: config.EMAIL_SMTP_USER ?? null,
        password: config.EMAIL_SMTP_PASSWORD ?? null,
        from: config.EMAIL_FROM,
      });
  }
}
