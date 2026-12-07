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
        // The import wizard runs against a fake tenant in tests (see src/lib/env.ts).
        // `pnpm start` is a production build, which requires TRUSTED_PROXY_HOPS; no proxy here.
        // Uploaded files go to a temporary directory (production builds refuse memory storage).
        env: {
          FEATURE_IMPORT_WIZARD: "demo",
          TRUSTED_PROXY_HOPS: process.env.TRUSTED_PROXY_HOPS ?? "0",
          FILE_STORAGE_DIR: process.env.FILE_STORAGE_DIR ?? path.join(tmpdir(), "iem-e2e-files"),
        },
      },
});
