import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Local runs read DATABASE_URL from .env.local (the standalone server does not load it).
// Variables already set in the environment (CI) win.
if (!process.env.CI && existsSync(".env.local")) process.loadEnvFile(".env.local");

const port = Number(process.env.PORT ?? 3000);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${port}`;
// Centers are served at <slug>.localhost:<port>; Chromium resolves *.localhost to loopback.
const rootDomain = `localhost:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "off",
    // Allows a pre-installed browser outside CI (e.g. PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium).
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : undefined,
  },
  // Every user-visible story is checked at phone (375 px) and desktop (1280 px) widths.
  projects: [
    { name: "phone", use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 812 } } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `PORT=${port} APP_ROOT_DOMAIN=${rootDomain} pnpm start`,
        url: `${baseURL}/api/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        // The import wizard is switched on for signed-in staff (feature flag, src/lib/env.ts).
        // `pnpm start` is a production build, which requires TRUSTED_PROXY_HOPS and
        // AUTH_EMAIL_HMAC_KEY. One trusted hop: sign-in tests send their own X-Forwarded-For so
        // each test has its own rate-limit bucket (requests without it record no IP). The HMAC
        // key is a public test-only value.
        env: {
          FEATURE_IMPORT_WIZARD: "on",
          // Platform support access (ADR 0027): the admin host at admin.localhost, when the support login is set.
          // The keys are public test-only values.
          ...(process.env.DATABASE_SUPPORT_URL
            ? { FEATURE_SUPPORT_ACCESS: "on", ADMIN_HOST: "on", ADMIN_TOTP_KEY: Buffer.from("e2e-only-admin-totp-key-32-bytes").toString("base64") }
            : {}),
          FEATURE_PORTAL_CONSENT: "on",
          FEATURE_SESSION_CHANGES: "on",
          FEATURE_STUDENT_MOVE: "on",
          FEATURE_WAITING_LISTS: "on",
          FEATURE_NEXT_LEVEL: "on",
          FEATURE_MAKEUP_SCHEDULING: "on",
          FEATURE_PLACEMENT_TESTS: "on",
          FEATURE_VOUCHERS: "on",
          FEATURE_REFERRALS: "on",
          FEATURE_MANUAL_DISCOUNTS: "on",
          FEATURE_PROMOTION_REPORTS: "on",
          FEATURE_OWNER_APPROVALS: "on",
          FEATURE_OWNER_ALERTS: "on",
          FEATURE_RECORD_MERGE: "on",
          FEATURE_STUDENT_FIELDS: "on",
          FEATURE_WEEKLY_CALENDAR: "on",
          FEATURE_TEACHER_AVAILABILITY: "on",
          FEATURE_LEAVE_REQUESTS: "on",
          FEATURE_SUBSTITUTES: "on",
          FEATURE_CLOSURE_REPLAN: "on",
          FEATURE_SCHEDULE_MESSAGES: "on",
          // Linking families to Zalo (#137): the simulator's codes, shared phones and follow events.
          FEATURE_ZALO_LINKING: "on",
          ZALO_SHARED_PHONE_PROVEN: "on",
          FEATURE_CONSENT_WITHDRAWAL: "on",
          // Settings → Báo cáo tuần (#162); the default everywhere else stays off.
          FEATURE_WEEKLY_SUMMARY: "on",
          // Absence reports from Zalo messages (#136); the fake AI, as DEPLOY_ENV=test leaves AI_PROVIDER unset.
          FEATURE_ABSENCE_MESSAGES: "on",
          // AI lesson summary (#138): off by default, as the isolation spec expects 404 from its route. Only the
          // lesson-summary spec runs with it on (E2E_LESSON_SUMMARY=on, its own CI step; the fake AI).
          FEATURE_LESSON_SUMMARY: process.env.E2E_LESSON_SUMMARY === "on" ? "on" : "off",
          TRUSTED_PROXY_HOPS: "1",
          AUTH_EMAIL_HMAC_KEY: process.env.AUTH_EMAIL_HMAC_KEY ?? "e2e-test-only-email-hmac-key-not-secret",
          // DEPLOY_ENV=test: dev-only pages and the fake one-time code outbox (ADR 0009); the
          // production build would otherwise count as production.
          DEPLOY_ENV: "test",
          OTP_CHANNEL: "fake",
          // Incoming Zalo events (#135): public test-only values, so the signed webhook can be called.
          ZALO_APP_ID: "fake-app",
          ZALO_WEBHOOK_SECRET: "fake-webhook-secret-e2e",
          // Uploaded files go to a temporary directory (production builds refuse memory storage).
          FILE_STORAGE_DIR: process.env.FILE_STORAGE_DIR ?? path.join(tmpdir(), "iem-e2e-files"),
        },
      },
});
