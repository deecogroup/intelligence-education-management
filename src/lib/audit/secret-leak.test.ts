// Security review (issue #187 AC3): logs, audit entries and error reports do not carry secrets.
// The audit writer and the error reporter each have their own tests; this file states the
// guarantee as a whole and adds a static check over every console.* call in the app.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scrubText } from "@/lib/observability/scrub";
import { sanitizeAuditMetadata } from "./sanitize";

const j = (...p: string[]) => p.join("");

describe("audit metadata drops secrets", () => {
  const input = {
    password: "x", newPassword: "x", token: "t", resetToken: "t", otpCode: "123456", smsCode: "123456", apiKey: "k",
    authorization: "Bearer abc", cookie: "a=b", sessionId: "s", secret: "s", connectionString: "postgres://u:p@h/db",
    reasonCode: "late", count: 3, studentId: "00000000-0000-4000-8000-000000000001",
    nested: { clientSecret: "c", ok: "yes" },
    value: j("postgres", "://u:", "pw@host/db"),
    list: [{ hash: "h" }],
  };
  it("keeps only ids, codes and counts", () => {
    const { data } = sanitizeAuditMetadata(input);
    const flat = JSON.stringify(data);
    for (const bad of ["password", "token", "otp", "smsCode", "apiKey", "authorization", "cookie", "sessionId", "secret", "clientSecret", "postgres://", "hash"]) {
      expect(flat.toLowerCase()).not.toContain(bad.toLowerCase());
    }
    expect(data).toMatchObject({ reasonCode: "late", count: 3, studentId: input.studentId });
  });
});

describe("error text is scrubbed", () => {
  it("redacts bearer tokens, emails and quoted values", () => {
    const out = scrubText(j("failed for a@example.com with Bearer ", "a".repeat(40), " and key (token)=(abc)"));
    expect(out).not.toContain("a@example.com");
    expect(out).not.toContain("a".repeat(40));
  });
});

describe("console calls in the app never name a secret", () => {
  const SECRET_WORDS = /\b(password|passwd|secret|token|cookie|authorization|apikey|api_key|otp|connectionString|DATABASE_URL|DATABASE_OWNER_URL|credential)s?\b/i;
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) return files(p);
      return /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
    });
  }
  it("no console.* argument interpolates or logs a variable named like a secret", () => {
    const hits: string[] = [];
    for (const f of files("src")) {
      const text = readFileSync(f, "utf8");
      // The argument list of each console call (up to the closing parenthesis on the same statement).
      for (const m of text.matchAll(/console\.(?:log|info|warn|error|debug)\(([^;]*?)\);/gs)) {
        const args = m[1];
        // A plain string literal that merely mentions the word ("password reset failed") is fine;
        // an identifier, property or template placeholder is not.
        const withoutLiterals = args.replace(/"[^"\n]*"|'[^'\n]*'/g, '""').replace(/`[^`]*`/g, (t) => (t.includes("${") ? t : '""'));
        if (SECRET_WORDS.test(withoutLiterals)) hits.push(`${f}: ${args.trim().slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
