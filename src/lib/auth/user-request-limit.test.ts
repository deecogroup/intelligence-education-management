import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { USER_REQUEST_CLASSES } from "@/db/schema";
import { ERROR_STATUS } from "@/lib/errors";
import { isSupportSetting, SETTING_KEYS, settingDefault } from "@/lib/settings/registry";

// #575, ADR 0021. The counting itself is tested in tests/db/user-request-limit.test.ts.

const API = path.resolve(__dirname, "../../app/api");
const PORTAL = path.resolve(__dirname, "../../app/portal");
const routesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => path.basename(f) === "route.ts")
    .map((f) => ({ name: path.dirname(f), source: readFileSync(path.join(dir, f), "utf8") }));
const routes = routesIn(API);

describe("heavy signed-in routes are limited per user (AC1)", () => {
  const limited = (source: string) => /await limitUserRequest\(/.test(source) || /limited: true/.test(source);

  it("every staff route that answers a file counts the request", () => {
    const files = routes.filter((r) => r.source.includes("content-disposition"));
    expect(files.length).toBeGreaterThanOrEqual(14);
    expect(files.filter((r) => !limited(r.source)).map((r) => r.name)).toEqual([]);
  });

  it("the role is checked before the request is counted, so a wrong role is 403 and audited, never 429", () => {
    const counting = routes.filter((r) => /await limitUserRequest\(/.test(r.source));
    expect(counting.length).toBeGreaterThanOrEqual(12);
    const late = counting.filter((r) => {
      const check = r.source.search(/^\s*authorize\w*\(/m);
      return check < 0 || check > r.source.indexOf("await limitUserRequest(");
    });
    expect(late.map((r) => r.name)).toEqual([]);
  });

  it.each(["import/files", "import/jobs/[jobId]/check", "import/jobs/[jobId]/commit", "import/jobs/[jobId]/undo"])("%s counts the request", (name) => {
    expect(limited(routes.find((r) => r.name === name)!.source)).toBe(true);
  });
});

describe("the portal's files are limited per family sign-in (#591)", () => {
  it("every portal route that answers a file counts the request after the sign-in", () => {
    const files = routesIn(PORTAL).filter((r) => r.source.includes("content-disposition"));
    expect(files.length).toBeGreaterThanOrEqual(1);
    const wrong = files.filter((r) => {
      const signIn = r.source.indexOf("await requirePortal()");
      return signIn < 0 || signIn > r.source.indexOf("await limitPortalReceiptDownload(");
    });
    expect(wrong.map((r) => r.name)).toEqual([]);
  });
});

describe("limits and answer", () => {
  it("has the documented defaults (defaults.md rows 417 and 418), changed by support only", () => {
    const keys = SETTING_KEYS.filter((k) => k.startsWith("limits."));
    expect(Object.fromEntries(keys.map((k) => [k, settingDefault(k)]))).toEqual({
      "limits.window_minutes": 15,
      "limits.import_max": 60,
      "limits.data_export_max": 20,
      "limits.report_download_max": 200,
      "limits.receipt_download_max": 300,
      "limits.portal_receipt_download_max": 60,
    });
    // One per staff class, the window and the families' receipt PDFs.
    expect(keys).toHaveLength(USER_REQUEST_CLASSES.length + 2);
    expect(keys.every(isSupportSetting)).toBe(true);
  });

  it("answers 429 with the existing text", () => {
    expect(ERROR_STATUS.rate_limited).toBe(429);
    expect(vi.errors.rate_limited).toBeTruthy();
  });
});
