import { z } from "zod";

// All configuration comes from environment variables (portability rule).
// Add each new variable here and in .env.example.
//
// Validated lazily on first use (request time or server start), never at import time, so
// `next build` does not need runtime-only variables.

/** Local development default. Never used in production: there it must be set explicitly. */
export const DEV_ROOT_DOMAIN = "localhost:3000";

export const DEPLOY_ENVS = ["development", "test", "staging", "production"] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

/** Values of OTP_CHANNEL. Only `fake` is implemented (#42); see ADR 0009 §2. */
export const OTP_CHANNELS = ["fake", "sms", "zalo"] as const;
const IMPLEMENTED_OTP_CHANNELS: ReadonlySet<string> = new Set(["fake"]);

/**
 * Values of MESSAGE_CHANNEL: how the queue worker delivers family messages (#80, #81). `fake`
 * delivers nothing and keeps the rendered text on the message row for /dev/outbox; `zalo` is the
 * Zalo Official Account channel (ADR 0020), disabled while its credentials are not set.
 */
export const MESSAGE_CHANNEL_VALUES = ["fake", "zalo"] as const;

/**
 * Values of AI_PROVIDER (#136, ADR 0030 §1): who reads parents' absence messages and writes lesson summaries (ADR 0031). Only `fake` exists
 * (fixed phrases, no network); no real provider is chosen (defaults row 63).
 */
export const AI_PROVIDER_VALUES = ["fake"] as const;

/** Values of EMAIL_DRIVER (issue #178): how staff emails are delivered. The provider is not decided. */
export const EMAIL_DRIVER_VALUES = ["fake", "smtp"] as const;

/**
 * Public development key for the email HMAC. Never used in production (parseEnv requires
 * AUTH_EMAIL_HMAC_KEY there). Rate-limit rows made with it reveal nothing a guess could not.
 */
export const DEV_EMAIL_HMAC_KEY = "iem-development-only-email-hmac-key-not-secret";

/** Public development key for the support sign-in digests (ADR 0027). Development and test only. */
export const DEV_ADMIN_HMAC_KEY = "iem-development-only-admin-hmac-key-not-secret";

/**
 * Public development key for portal one-time code hashes (ADR 0010). Used only in development
 * and test deployments; staging and production need OTP_HMAC_KEY whenever codes are enabled.
 */
export const DEV_OTP_HMAC_KEY = "iem-development-only-otp-hmac-key-not-secret";

/** A positive integer from a string variable, with a default. */
const positiveInt = (fallback: number) =>
  z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{0,3}$/, "must be an integer from 1 to 9999")
    .transform(Number)
    .optional()
    .transform((v) => v ?? fallback);

/** A positive integer from a string variable up to `max` (the database's bounds), with a default. */
const boundedInt = (fallback: number, max: number, digits = 4) =>
  z
    .string()
    .trim()
    .regex(new RegExp(`^[1-9][0-9]{0,${digits - 1}}$`), `must be an integer from 1 to ${max}`)
    .transform(Number)
    .refine((n) => n <= max, `must be an integer from 1 to ${max}`)
    .optional()
    .transform((v) => v ?? fallback);

/** An optional http(s) URL for a webhook. It is a secret: never logged. */
const webhookUrl = (name: string) =>
  z
    .string()
    .trim()
    .url(`${name} must be a URL`)
    .refine((v) => /^https:\/\//.test(v) || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(v), `${name} must be https (http only for localhost)`)
    .optional();

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    // App role (iem_app): row-level security applies. Used by the web app and tests.
    DATABASE_URL: z.string().url().optional(),
    // Migration owner role (iem_owner): used only by db:migrate, db:rollback and db:seed.
    DATABASE_OWNER_URL: z.string().url().optional(),
    // Root domain that center subdomains hang off, e.g. `yourapp.com`. Required in production.
    APP_ROOT_DOMAIN: z.string().trim().min(1).optional(),
    // Import wizard (#11, #27): unfinished feature, "on" or "off". The wizard runs as the
    // signed-in user with the role × branch checks (#6); the old "demo" mode (fake tenant,
    // x-demo-role header) is gone. Jobs and mappings are in the database and files go through
    // the storage adapter (#57), but parseEnv still refuses "on" unless the root domain is
    // localhost: the wizard is unfinished, there is no cloud blob adapter yet (0001), and real
    // customer files may only be uploaded on a local machine.
    FEATURE_IMPORT_WIZARD: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(
        z.enum(["off", "on"], {
          error: (issue) =>
            issue.input === "demo"
              ? "FEATURE_IMPORT_WIZARD=demo was removed (issue #6): use on, with a seeded sign-in"
              : "FEATURE_IMPORT_WIZARD must be on or off",
        }),
      ),
    // Portal consent screen (#45): "on" shows parents the consent screen before any child data
    // when a child has no granted portal consent. Off by default until the legal check on the
    // wording (defaults row 27); the wording is a placeholder (docs/content/portal-consent.md).
    FEATURE_PORTAL_CONSENT: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_PORTAL_CONSENT must be on or off" })),
    // Consent withdrawal in the portal (#175): "on" lets a parent or an adult student withdraw and
    // grant again the messages and portal consent at Cài đặt → Đồng ý. Off by default (ADR 0010 §5).
    FEATURE_CONSENT_WITHDRAWAL: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_CONSENT_WITHDRAWAL must be on or off" })),
    // One-off session changes (#101): move, cancel or add a session from the class detail. Off by
    // default until the story is done and the owner has agreed row 242 of the defaults register.
    FEATURE_SESSION_CHANGES: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_SESSION_CHANGES must be on or off" })),
    // Moving a student to another class of the same course (#144): the roster action "Chuyển lớp".
    // Off by default; stays off in production until the parent message (follow-up) lands.
    FEATURE_STUDENT_MOVE: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_STUDENT_MOVE must be on or off" })),
    // Waiting list of a planned class, "schedule later" and the class opening (#145). Off by default
    // (no tab, no option, no dialog; the actions answer not found); the notification bell also
    // shows when this is on.
    FEATURE_WAITING_LISTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_WAITING_LISTS must be on or off" })),
    // Next-level class proposal near the end of a course (#146): "on" shows the class tab and the list
    // count; effective only together with FEATURE_WAITING_LISTS (the confirmed proposal lives on that
    // waiting list). Off by default; the functions then answer not found.
    FEATURE_NEXT_LEVEL: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_NEXT_LEVEL must be on or off" })),
    // Platform support access (#185, ADR 0027): "on" opens the center owner's screens (PR 7) and lets an
    // instance with ADMIN_HOST=on serve the admin host. Off by default: the admin host is then "not found".
    FEATURE_SUPPORT_ACCESS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_SUPPORT_ACCESS must be on or off" })),
    // Whether this instance serves `admin.<root domain>`. Only such an instance gets the three settings below.
    ADMIN_HOST: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "ADMIN_HOST must be on or off" })),
    // The support login (iem_support): no table rights, only the functions of ADR 0027 §11. Admin instance only.
    DATABASE_SUPPORT_URL: z.string().url().optional(),
    // 32 random bytes, base64: encrypts the support accounts' second-factor secrets. _PREVIOUS only decrypts,
    // during a key change. Admin instance only; never the worker. Secret store.
    ADMIN_TOTP_KEY: z.string().trim().min(1).optional(),
    ADMIN_TOTP_KEY_PREVIOUS: z.string().trim().min(1).optional(),
    // HMAC key for the email and IP digests of support sign-ins. At least 32 characters. Not AUTH_EMAIL_HMAC_KEY,
    // so support rows cannot be matched with sign-ins at centers. Admin instance only. Secret store.
    ADMIN_HMAC_KEY: z.string().min(32, "ADMIN_HMAC_KEY must be at least 32 characters").optional(),
    // Make-up scheduling (#126): "on" shows "Xếp lịch học bù" on the student profile and the teacher's
    // separate make-up sheet. Off by default; the schedule, unbook and booking-mark actions then
    // answer not found. The attendance save's make-up sync is always on.
    FEATURE_MAKEUP_SCHEDULING: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_MAKEUP_SCHEDULING must be on or off" })),
    // Placement tests (#165): "on" shows the "Kiểm tra đầu vào" section on a lead's profile, the
    // assigned teacher's result page and the suggested level on the enrol screen. Off by default;
    // the actions then answer not found. The tables and database rules are always in place.
    FEATURE_PLACEMENT_TESTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_PLACEMENT_TESTS must be on or off" })),
    // Vouchers and gifts (#148): "on" shows Promotions > Vouchers, the voucher code field on the enrol
    // form and the gift section of an enrolment. Off by default; the actions then answer not found.
    // The tables and database rules are always in place.
    FEATURE_VOUCHERS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_VOUCHERS must be on or off" })),
    // Referrals (#149): "on" shows Lead detail > Referred by and Promotions > Referrals, and schedules
    // the reward job (referral.reward). Off by default; the actions then answer not found and no
    // referral is rewarded. The tables and database rules are always in place.
    FEATURE_REFERRALS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_REFERRALS must be on or off" })),
    // Manual discounts (#147): "on" shows "Đề xuất giảm giá" on an enrolment, the owner's approvals
    // list and the "price pending" marks; a branch manager's price change goes through a request.
    // Off by default; the table, the decide function and the database rules are always in place.
    FEATURE_MANUAL_DISCOUNTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_MANUAL_DISCOUNTS must be on or off" })),
    // Discount, referral and promotion usage reports (#166): "on" shows Reports > Promotions and its Excel
    // export (owner, branch managers, accountants). Off by default; the report only reads.
    FEATURE_PROMOTION_REPORTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_PROMOTION_REPORTS must be on or off" })),
    // The owner's approvals inbox "Cần duyệt" on the phone (#163): "on" shows the list and the decision screens of waiting
    // discounts, refunds, commission and pay statements and promotion drafts (owner only). Off by default; the decisions
    // are the existing functions of each module, always in place.
    FEATURE_OWNER_APPROVALS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_OWNER_APPROVALS must be on or off" })),
    // Owner alerts (#161): "on" schedules the daily alert job (queue owner.alerts), shows the alert panel on the
    // overview and Settings → Cảnh báo. Off by default; the database part is always in place.
    FEATURE_OWNER_ALERTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_OWNER_ALERTS must be on or off" })),
    // Weekly owner summary by email (#162, ADR 0023): "on" schedules the five-minute check (queue owner.weekly_summary)
    // and shows Settings → Báo cáo tuần. Off by default; the database part (migration 0183) is always in place.
    FEATURE_WEEKLY_SUMMARY: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_WEEKLY_SUMMARY must be on or off" })),
    // The center's own student fields (#172): "on" shows Settings > Trường học viên, the fields on the student form and
    // profile, the import mapping targets and the fields for teachers and HR. Off by default; the database part
    // (migration 0178) is always in place.
    FEATURE_STUDENT_FIELDS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_STUDENT_FIELDS must be on or off" })),
    // Merging duplicate records (#171): "on" shows "Gộp hồ sơ" on a student's and a parent's profile
    // (owner and branch managers). Off by default; the merge functions and the database rules
    // (migration 0153) are always in place.
    FEATURE_RECORD_MERGE: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_RECORD_MERGE must be on or off" })),
    // Staff weekly calendar by room, class or teacher (#140): "on" shows it at /staff/schedule. Off by
    // default (that address keeps the placeholder); the service and the database rules are always in place.
    FEATURE_WEEKLY_CALENDAR: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_WEEKLY_CALENDAR must be on or off" })),
    // Teacher weekly availability screens (#103): "on" shows the editor and the week grid. Off by
    // default until the pilot center has agreed the wording; the service and the database rules are
    // always in place.
    FEATURE_TEACHER_AVAILABILITY: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_TEACHER_AVAILABILITY must be on or off" })),
    // Teacher leave requests and in-app notifications (#104): "on" shows the leave form, "My leave" and the
    // notification bell. Off by default; the service and the database rules are always in place.
    FEATURE_LEAVE_REQUESTS: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_LEAVE_REQUESTS must be on or off" })),
    // Substitute picker (#106): "on" shows the picker opened from the needs-substitute list. Off by
    // default; the service and the database rules are always in place.
    FEATURE_SUBSTITUTES: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_SUBSTITUTES must be on or off" })),
    // Closure re-plan (#102): "on" shows the impact preview after a closure is saved or removed and the
    // flagged-session badges. Off by default; the service and the database rules are always in place.
    FEATURE_CLOSURE_REPLAN: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_CLOSURE_REPLAN must be on or off" })),
    // Schedule change messages (#139): "on" lets the worker's schedule.notices job gather staff members'
    // session changes into notices and message the families, and the portal timetable mark changed
    // sessions. Off by default; the database objects are always in place.
    FEATURE_SCHEDULE_MESSAGES: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_SCHEDULE_MESSAGES must be on or off" })),
    // Linking families to the center's Zalo account (#137, ADR 0029): "on" shows the badge, the QR dialog and
    // the page /zalo, sends the invitation, and lets the webhook read codes, follow events and shared phones.
    // Off by default; the database objects are always in place.
    FEATURE_ZALO_LINKING: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_ZALO_LINKING must be on or off" })),
    // A phone number shared with the Official Account links a parent only when Zalo proves it is the sender's own
    // (#137, ADR 0029 §3). Off by default: a match then goes to review. Set it "on" in tests and staging;
    // production only after that fact about Zalo is checked (ADR 0029 §10).
    ZALO_SHARED_PHONE_PROVEN: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "ZALO_SHARED_PHONE_PROVEN must be on or off" })),
    // Absence reports read from parents' Zalo messages (#136, ADR 0030): "on" lets the webhook queue the reading
    // job and the worker answer the parent. Off by default, and off in production until staff have the list of
    // unclear messages (#134); the database part (migration 0188) is always in place.
    FEATURE_ABSENCE_MESSAGES: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_ABSENCE_MESSAGES must be on or off" })),
    // AI lesson summary for parents on the teacher's lesson report (#138, ADR 0031): "on" lets the route answer and the
    // report view offer the button (also needs the center's setting `lesson_summary.ai_enabled` and a provider).
    FEATURE_LESSON_SUMMARY: z
      .string()
      .trim()
      .optional()
      .transform((v) => v ?? "off")
      .pipe(z.enum(["off", "on"], { error: "FEATURE_LESSON_SUMMARY must be on or off" })),
    // The AI provider of both AI features (absence messages, ADR 0030 §1; lesson summaries, ADR 0031 §1): only `fake`
    // exists. Unset means fake outside production and no provider in production. fake is refused in production.
    AI_PROVIDER: z.enum(AI_PROVIDER_VALUES, { error: "AI_PROVIDER must be fake or unset" }).optional(),
    // Private file storage (src/lib/storage): absolute path of a directory (a mounted volume in
    // containers). Unset = in memory, lost on restart; refused in production.
    FILE_STORAGE_DIR: z.string().trim().min(1).optional(),
    // Largest ZIP of the owner's data export (#181, ADR 0018 §4); over it the export fails with `too_large`.
    // The ZIP is built in memory, so keep this below the worker's memory. Default 512 MiB.
    DATA_EXPORT_MAX_BYTES: z.coerce.number().int().positive().default(536_870_912),
    // Number of reverse proxies in front of the app that append to X-Forwarded-For (0004-auth).
    // 0 = no trusted proxy: the client IP is unknown and recorded as null (local development).
    // Expected 1 behind Azure Container Apps ingress (verify on staging). Set it exactly: too high lets clients choose
    // their own IP (spoofing the audit log and rate limits), too low records a proxy's IP.
    // Required when NODE_ENV=production (no silent default there); 0 elsewhere.
    TRUSTED_PROXY_HOPS: z
      .string()
      .trim()
      .regex(/^[0-5]$/, "TRUSTED_PROXY_HOPS must be an integer from 0 to 5")
      .transform(Number)
      .optional(),
    // Which deployment this is (ADR 0009 §1). NODE_ENV cannot tell: Playwright and staging both
    // run a production build. Default: production when NODE_ENV=production (fail-safe), else
    // development. development and test are refused unless the root domain is localhost.
    // Code that asks "is this a real deployment?" reads DEPLOY_ENV, never NODE_ENV.
    DEPLOY_ENV: z.enum(DEPLOY_ENVS).optional(),
    // Channel for portal one-time codes (ADR 0009 §2, #42): fake | sms | zalo. Unset means fake
    // in development and test, and codes disabled on staging and production. fake is refused
    // in production; sms and zalo are not implemented yet.
    OTP_CHANNEL: z.enum(OTP_CHANNELS).optional(),
    // How the message queue worker delivers family messages (#80, ADR 0011): fake only until
    // the Zalo and SMS stories. Unset means fake in development, test and staging (nothing ever
    // reaches a real person from staging) and no channel in production, where the worker then
    // records `channel_not_configured`. fake is refused in production.
    MESSAGE_CHANNEL: z.enum(MESSAGE_CHANNEL_VALUES).optional(),
    // The platform's Zalo app (#81, ADR 0020), shared by all centers. Used with MESSAGE_CHANNEL=zalo.
    // None of the three set: Zalo is disabled. Some: startup error. The secret and the key are
    // secrets (secret store) and never logged; the key goes to the worker and `pnpm zalo:connect` only.
    ZALO_APP_ID: z.string().trim().min(1).optional(),
    ZALO_APP_SECRET: z.string().trim().min(1).optional(),
    // Incoming Zalo events (#135, ADR 0028): the key Zalo signs them with (web app only, secret store). Unset =
    // the webhook answers 404. With it, ZALO_APP_ID is required too; never give the web app the two below.
    ZALO_WEBHOOK_SECRET: z.string().trim().min(16, "ZALO_WEBHOOK_SECRET must be at least 16 characters").optional(),
    // 32 random bytes, base64: encrypts the stored provider tokens. _PREVIOUS only decrypts, during a key change.
    CHANNEL_CREDENTIAL_KEY: z.string().trim().min(1).optional(),
    CHANNEL_CREDENTIAL_KEY_PREVIOUS: z.string().trim().min(1).optional(),
    // Staff email channel (#178). Unset means fake in development, test and staging (kept for
    // /dev/outbox in development and test only, nothing is ever sent) and no driver in
    // production, where sending records `channel_not_configured`. fake is refused in production;
    // smtp is refused on staging (nothing reaches real people from there) and needs the host and
    // sender. The password comes from the secret store.
    EMAIL_DRIVER: z.enum(EMAIL_DRIVER_VALUES).optional(),
    // Sender: `no-reply@yourapp.com` or `Name <no-reply@yourapp.com>`. Required with smtp.
    EMAIL_FROM: z.string().trim().min(3).max(200).optional(),
    EMAIL_SMTP_HOST: z.string().trim().min(1).optional(),
    EMAIL_SMTP_PORT: z
      .string()
      .trim()
      .regex(/^[1-9][0-9]{0,4}$/, "EMAIL_SMTP_PORT must be a port number")
      .transform(Number)
      .refine((n) => n <= 65535, "EMAIL_SMTP_PORT must be a port number")
      .optional(),
    // "on" = implicit TLS from the first byte (usually port 465); "off" = STARTTLS, required
    // (usually 587). Default: on for port 465, else off. Plain text is never used.
    EMAIL_SMTP_SECURE: z.enum(["on", "off"]).optional(),
    EMAIL_SMTP_USER: z.string().trim().min(1).optional(),
    EMAIL_SMTP_PASSWORD: z.string().min(1).optional(),
    // Sign-in (#5, 0004-auth §4). Key for HMAC-SHA256 of the normalised email in login_attempt
    // (rate limiting without storing emails). At least 32 characters, random, from the secret
    // store. Required when NODE_ENV=production; elsewhere a fixed, public development key is used.
    // Changing it resets per-email rate-limit counts (old rows no longer match); nothing else.
    AUTH_EMAIL_HMAC_KEY: z.string().min(32, "AUTH_EMAIL_HMAC_KEY must be at least 32 characters").optional(),
    // Failed sign-ins allowed per IP address, and per email, within one center during the
    // window; the next attempt is refused until older failures leave the window.
    AUTH_MAX_FAILURES_PER_IP: positiveInt(5),
    AUTH_MAX_FAILURES_PER_EMAIL: positiveInt(5),
    AUTH_FAILURE_WINDOW_MINUTES: positiveInt(15),
    // Password reset requests (#179, 0004 §9): at most this many per email and per IP bucket within
    // the window (minutes) in one center; the next request is answered like any other but sends
    // nothing. The database accepts 1..1000 requests and 1..1440 minutes.
    PASSWORD_RESET_MAX_PER_EMAIL: boundedInt(5, 1000),
    PASSWORD_RESET_MAX_PER_IP: boundedInt(5, 1000),
    PASSWORD_RESET_WINDOW_MINUTES: boundedInt(60, 1440),
    // Signed-out limits per client IP across every center (#361, ADR 0017). Each signed-out endpoint
    // counts requests per IP (IPv4 address or IPv6 /64) over all centers in a fixed window; past the
    // maximum the endpoint answers as it does for its per-center limit. "off" turns the layer off
    // (the per-center limits stay). Maximum 1..100000 per window, window 1..1440 minutes.
    SIGNED_OUT_IP_LIMITS: z.enum(["on", "off"], { error: "SIGNED_OUT_IP_LIMITS must be on or off" }).default("on"),
    SIGNED_OUT_IP_MAX_STAFF_SIGN_IN: boundedInt(60, 100000, 6),
    SIGNED_OUT_IP_MAX_PORTAL_CODE_REQUEST: boundedInt(30, 100000, 6),
    SIGNED_OUT_IP_MAX_PORTAL_CODE_CHECK: boundedInt(60, 100000, 6),
    SIGNED_OUT_IP_MAX_PORTAL_LINK: boundedInt(60, 100000, 6),
    SIGNED_OUT_IP_MAX_PASSWORD_RESET_REQUEST: boundedInt(20, 100000, 6),
    SIGNED_OUT_IP_WINDOW_MINUTES_STAFF_SIGN_IN: boundedInt(15, 1440),
    SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_CODE_REQUEST: boundedInt(15, 1440),
    SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_CODE_CHECK: boundedInt(15, 1440),
    SIGNED_OUT_IP_WINDOW_MINUTES_PORTAL_LINK: boundedInt(15, 1440),
    SIGNED_OUT_IP_WINDOW_MINUTES_PASSWORD_RESET_REQUEST: boundedInt(60, 1440),
    // Development only: "1" names the session cookie `iem_session` without the `__Host-`
    // prefix and without `Secure`, for browsers that refuse Secure cookies on
    // http://<center>.localhost (Safari). Refused when NODE_ENV=production or the root domain is
    // not localhost. Chromium and Firefox do not need it.
    AUTH_INSECURE_DEV_COOKIE: z.enum(["0", "1"]).default("0"),
    // Portal sign-in (#43, ADR 0010). Key for HMAC-SHA256 of one-time codes: at least 32
    // random characters from the secret store. Required on staging and production when
    // OTP_CHANNEL is set; development and test use a public key.
    OTP_HMAC_KEY: z.string().min(32, "OTP_HMAC_KEY must be at least 32 characters").optional(),
    // Codes per phone and per IP within the window (minutes), and per phone in 24 hours.
    OTP_MAX_PER_PHONE: positiveInt(3),
    OTP_MAX_PER_IP: positiveInt(10),
    OTP_WINDOW_MINUTES: positiveInt(15),
    OTP_MAX_CHECK_FAILURES_PER_IP: positiveInt(20),
    OTP_MAX_PER_PHONE_PER_DAY: positiveInt(10),
    // Monitoring (#183, ADR 0016). Everything is optional: with nothing set, errors and alerts go
    // to stdout as one JSON line each, and /api/metrics is off.
    // Where error reports go: log (default) | webhook (POST JSON to ERROR_REPORTER_URL).
    ERROR_REPORTER: z.enum(["log", "webhook"], { error: "ERROR_REPORTER must be log or webhook" }).default("log"),
    ERROR_REPORTER_URL: webhookUrl("ERROR_REPORTER_URL"),
    // Where alerts go: log (default) | webhook (POST JSON to ALERT_WEBHOOK_URL).
    ALERT_CHANNEL: z.enum(["log", "webhook"], { error: "ALERT_CHANNEL must be log or webhook" }).default("log"),
    ALERT_WEBHOOK_URL: webhookUrl("ALERT_WEBHOOK_URL"),
    // Alert when a center has MORE than this many failed messages within the window (minutes).
    ALERT_FAILED_MESSAGES_THRESHOLD: positiveInt(20),
    ALERT_FAILED_MESSAGES_WINDOW_MINUTES: positiveInt(60),
    // Alert when the oldest due delivery job has waited longer than this many minutes.
    ALERT_QUEUE_BACKLOG_MINUTES: positiveInt(15),
    // The same alert is not repeated within this many minutes (per worker process).
    ALERT_COOLDOWN_MINUTES: positiveInt(60),
    // /api/health/worker is unhealthy when the worker's last heartbeat is older than this (seconds).
    WORKER_HEALTH_MAX_AGE_SECONDS: positiveInt(180),
    // Bearer token for /api/metrics (at least 32 random characters, from the secret store).
    // Unset = the endpoint answers 404.
    METRICS_TOKEN: z.string().min(32, "METRICS_TOKEN must be at least 32 characters").optional(),
    // Base URL the alert links to its runbook step with, e.g. the repository's blob URL of
    // docs/runbooks. Unset = a repository-relative path.
    RUNBOOK_BASE_URL: z.string().trim().url().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production" && !value.APP_ROOT_DOMAIN) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_ROOT_DOMAIN"],
        message: "APP_ROOT_DOMAIN is required when NODE_ENV=production",
      });
    }
    if (value.NODE_ENV === "production" && value.TRUSTED_PROXY_HOPS === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXY_HOPS"],
        message: "TRUSTED_PROXY_HOPS is required when NODE_ENV=production (0 if no reverse proxy)",
      });
    }
    if (value.NODE_ENV === "production" && !value.AUTH_EMAIL_HMAC_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_EMAIL_HMAC_KEY"],
        message: "AUTH_EMAIL_HMAC_KEY is required when NODE_ENV=production",
      });
    }
    if (value.NODE_ENV === "production" && value.AUTH_INSECURE_DEV_COOKIE === "1") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_INSECURE_DEV_COOKIE"],
        message: "AUTH_INSECURE_DEV_COOKIE is never allowed when NODE_ENV=production",
      });
    }
  })
  .transform((value) => {
    const DEPLOY_ENV = value.DEPLOY_ENV ?? (value.NODE_ENV === "production" ? "production" : "development");
    const devLike = DEPLOY_ENV === "development" || DEPLOY_ENV === "test";
    return {
      ...value,
      DEPLOY_ENV,
      /** null = one-time codes disabled (sending returns channel_not_configured). */
      OTP_CHANNEL: value.OTP_CHANNEL ?? (devLike ? ("fake" as const) : null),
      APP_ROOT_DOMAIN: value.APP_ROOT_DOMAIN ?? DEV_ROOT_DOMAIN,
      TRUSTED_PROXY_HOPS: value.TRUSTED_PROXY_HOPS ?? 0,
      AUTH_EMAIL_HMAC_KEY: value.AUTH_EMAIL_HMAC_KEY ?? DEV_EMAIL_HMAC_KEY,
      /** null only outside development and test without the variable (refused when ADMIN_HOST=on). */
      ADMIN_HMAC_KEY: value.ADMIN_HMAC_KEY ?? (devLike ? DEV_ADMIN_HMAC_KEY : null),
      AUTH_INSECURE_DEV_COOKIE: value.AUTH_INSECURE_DEV_COOKIE === "1",
      /** null = no delivery channel (production until Zalo/SMS exist): messages fail `channel_not_configured`. */
      MESSAGE_CHANNEL: value.MESSAGE_CHANNEL ?? (DEPLOY_ENV === "production" ? null : ("fake" as const)),
      /** null = no AI provider (production): absence messages go to staff unread and no lesson summary is offered. */
      AI_PROVIDER: value.AI_PROVIDER ?? (DEPLOY_ENV === "production" ? null : ("fake" as const)),
      /** null = email not configured (production without a driver). */
      EMAIL_DRIVER: value.EMAIL_DRIVER ?? (DEPLOY_ENV === "production" ? null : ("fake" as const)),
      EMAIL_SMTP_PORT: value.EMAIL_SMTP_PORT ?? (value.EMAIL_SMTP_SECURE === "on" ? 465 : 587),
      EMAIL_SMTP_SECURE: (value.EMAIL_SMTP_SECURE ?? ((value.EMAIL_SMTP_PORT ?? 587) === 465 ? "on" : "off")) === "on",
      /** null only where codes are disabled (staging/production without OTP_CHANNEL). */
      OTP_HMAC_KEY: value.OTP_HMAC_KEY ?? (devLike ? DEV_OTP_HMAC_KEY : null),
    };
  });

export type Env = z.infer<typeof schema>;

const ZALO_SETTINGS = ["ZALO_APP_ID", "ZALO_APP_SECRET", "CHANNEL_CREDENTIAL_KEY"] as const;

/** True when a credential key value is 32 bytes of base64. */
function isCredentialKey(value: string): boolean {
  return /^[A-Za-z0-9+/_-]+={0,2}$/.test(value) && Buffer.from(value, "base64").length === 32;
}

/**
 * MESSAGE_CHANNEL=zalo (ADR 0020 §1): none of the three settings is allowed (Zalo is then disabled,
 * see getQueueChannels), all three are, a part is a startup error. Messages name the variable,
 * never its value.
 */
function validateZaloEnv(parsed: Pick<Env, (typeof ZALO_SETTINGS)[number] | "CHANNEL_CREDENTIAL_KEY_PREVIOUS">): void {
  const set = ZALO_SETTINGS.filter((n) => parsed[n] !== undefined);
  if (set.length > 0 && set.length < ZALO_SETTINGS.length) {
    const missing = ZALO_SETTINGS.filter((n) => parsed[n] === undefined);
    throw new Error(`MESSAGE_CHANNEL=zalo needs all of ${ZALO_SETTINGS.join(", ")} or none of them: ${missing.join(", ")} is not set`);
  }
  for (const name of ["CHANNEL_CREDENTIAL_KEY", "CHANNEL_CREDENTIAL_KEY_PREVIOUS"] as const) {
    const value = parsed[name];
    if (value !== undefined && !isCredentialKey(value)) throw new Error(`${name} must be 32 random bytes, base64 encoded`);
  }
}

/** ADMIN_HOST=on (ADR 0027 §9): the flag, the three secrets and, on real deployments, the client's address. */
function validateAdminEnv(parsed: Env): void {
  if (parsed.FEATURE_SUPPORT_ACCESS !== "on") throw new Error("ADMIN_HOST=on needs FEATURE_SUPPORT_ACCESS=on");
  for (const name of ["DATABASE_SUPPORT_URL", "ADMIN_TOTP_KEY", "ADMIN_HMAC_KEY"] as const) {
    if (!parsed[name]) throw new Error(`${name} is required when ADMIN_HOST=on`);
  }
  for (const name of ["ADMIN_TOTP_KEY", "ADMIN_TOTP_KEY_PREVIOUS"] as const) {
    const value = parsed[name];
    if (value !== undefined && !isCredentialKey(value)) throw new Error(`${name} must be 32 random bytes, base64 encoded`);
  }
  // ADR 0027 §9: not the public development value, and not the centers' key.
  if (!isDevLike(parsed) && (parsed.ADMIN_HMAC_KEY === DEV_ADMIN_HMAC_KEY || parsed.ADMIN_HMAC_KEY === parsed.AUTH_EMAIL_HMAC_KEY)) {
    throw new Error("ADMIN_HMAC_KEY must be its own secret: not the development value and not AUTH_EMAIL_HMAC_KEY");
  }
  if (!isDevLike(parsed) && parsed.TRUSTED_PROXY_HOPS < 1) {
    throw new Error("TRUSTED_PROXY_HOPS must be above 0 when ADMIN_HOST=on: the sign-in limits need the client address");
  }
}

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const parsed = schema.parse(source);
  // The import wizard is unfinished and real customer files stay on local machines: localhost only.
  if (parsed.FEATURE_IMPORT_WIZARD === "on" && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error("FEATURE_IMPORT_WIZARD=on is only allowed when APP_ROOT_DOMAIN is localhost");
  }
  // The insecure cookie has no __Host- prefix and no Secure flag: a local machine only.
  if (parsed.AUTH_INSECURE_DEV_COOKIE && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error("AUTH_INSECURE_DEV_COOKIE=1 is only allowed when APP_ROOT_DOMAIN is localhost");
  }
  // A plain-http webhook (localhost) is for development and test only.
  if (!isDevLike(parsed)) {
    for (const name of ["ERROR_REPORTER_URL", "ALERT_WEBHOOK_URL"] as const) {
      if (parsed[name]?.startsWith("http://")) throw new Error(`${name} must be https outside development and test`);
    }
  }
  // Dev-only pages (the fake outbox) open in development and test: never on a real host.
  if (isDevLike(parsed) && !LOCAL_HOSTS.test(parsed.APP_ROOT_DOMAIN)) {
    throw new Error(`DEPLOY_ENV=${parsed.DEPLOY_ENV} is only allowed when APP_ROOT_DOMAIN is localhost`);
  }
  if (parsed.OTP_CHANNEL === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "OTP_CHANNEL=fake is not allowed when DEPLOY_ENV=production: one-time codes would never reach anyone. " +
        "Set OTP_CHANNEL to a real channel, or leave it unset to disable one-time codes.",
    );
  }
  if (parsed.MESSAGE_CHANNEL === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "MESSAGE_CHANNEL=fake is not allowed when DEPLOY_ENV=production: family messages would never reach anyone. " +
        "Leave it unset until a real channel exists.",
    );
  }
  if (parsed.MESSAGE_CHANNEL === "zalo") validateZaloEnv(parsed);
  if (parsed.ADMIN_HOST === "on") validateAdminEnv(parsed);
  if (parsed.AI_PROVIDER === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "AI_PROVIDER=fake is not allowed when DEPLOY_ENV=production: parents' messages would be read, and lesson summaries written, by a test double. " +
        "Leave it unset: no real provider exists yet.",
    );
  }
  if (parsed.ZALO_WEBHOOK_SECRET !== undefined && parsed.ZALO_APP_ID === undefined) {
    throw new Error("ZALO_APP_ID is required when ZALO_WEBHOOK_SECRET is set");
  }
  if (parsed.EMAIL_DRIVER === "fake" && parsed.DEPLOY_ENV === "production") {
    throw new Error(
      "EMAIL_DRIVER=fake is not allowed when DEPLOY_ENV=production: staff emails would never reach anyone. " +
        "Set EMAIL_DRIVER=smtp, or leave it unset until a provider is chosen.",
    );
  }
  if (parsed.EMAIL_DRIVER === "smtp" && parsed.DEPLOY_ENV === "staging") {
    throw new Error("EMAIL_DRIVER=smtp is not allowed when DEPLOY_ENV=staging: nothing is sent to real people from staging. Use fake.");
  }
  if (parsed.EMAIL_DRIVER === "smtp") {
    if (!parsed.EMAIL_SMTP_HOST) throw new Error("EMAIL_SMTP_HOST is required when EMAIL_DRIVER=smtp");
    if (!parsed.EMAIL_FROM) throw new Error("EMAIL_FROM is required when EMAIL_DRIVER=smtp");
    if (!parsed.EMAIL_SMTP_USER !== !parsed.EMAIL_SMTP_PASSWORD) {
      throw new Error("EMAIL_SMTP_USER and EMAIL_SMTP_PASSWORD must be set together");
    }
    // Outside development the channel requires TLS (STARTTLS); on test only a local catcher may skip it.
    if (parsed.DEPLOY_ENV === "test" && !["localhost", "127.0.0.1"].includes(parsed.EMAIL_SMTP_HOST)) {
      throw new Error("EMAIL_DRIVER=smtp with DEPLOY_ENV=test needs EMAIL_SMTP_HOST=localhost or 127.0.0.1; use fake otherwise");
    }
  }
  if (parsed.ERROR_REPORTER === "webhook" && !parsed.ERROR_REPORTER_URL) {
    throw new Error("ERROR_REPORTER_URL is required when ERROR_REPORTER=webhook");
  }
  if (parsed.ALERT_CHANNEL === "webhook" && !parsed.ALERT_WEBHOOK_URL) {
    throw new Error("ALERT_WEBHOOK_URL is required when ALERT_CHANNEL=webhook");
  }
  if (parsed.OTP_CHANNEL !== null && !IMPLEMENTED_OTP_CHANNELS.has(parsed.OTP_CHANNEL)) {
    throw new Error(`OTP_CHANNEL=${parsed.OTP_CHANNEL} is not implemented yet; use fake or leave it unset`);
  }
  if (parsed.OTP_CHANNEL !== null && parsed.OTP_HMAC_KEY === null) {
    throw new Error(`OTP_HMAC_KEY is required when OTP_CHANNEL is set and DEPLOY_ENV=${parsed.DEPLOY_ENV}`);
  }
  return parsed;
}

/** True in development and test deployments, where dev-only pages and the fake outbox exist. */
export function isDevLike(value: Pick<Env, "DEPLOY_ENV">): boolean {
  return value.DEPLOY_ENV === "development" || value.DEPLOY_ENV === "test";
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
