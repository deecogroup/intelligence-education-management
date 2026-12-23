import { describe, expect, it } from "vitest";
import { checkFileName, scanLine } from "./secret-scan.mjs";

// Fake secrets are assembled at run time so this file itself stays clean for the scanner.
const j = (...p: string[]) => p.join("");

describe("secret-scan rules", () => {
  it.each([
    ["private key", j("-----BEGIN RSA PRIV", "ATE KEY-----"), "private-key"],
    ["aws key", j("id = AK", "IA", "ABCDEFGHIJKLMNOP"), "aws-access-key"],
    ["github token", j("t = gh", "p_", "a".repeat(36)), "github-token"],
    ["connection string", j("postgres", "://admin:", "Zq8vN2xLm@db-prod.internal.net:5432/app"), "connection-string"],
    ["azure key", j("Account", "Key=", "A".repeat(40), "=="), "azure-storage-key"],
    ["secret assignment", j('const clientSecret = "', "Zq8vN2xLmP4rT7yU9", '"'), "secret-assignment"],
    ["jwt", j("ey", "JhbGciOiJIUzI1NiJ9.", "ey", "JzdWIiOiIxMjM0NTY3ODkwIn0.", "abcdefghijklmnop"), "jwt"],
    ["unquoted env value", j("AUTH_EMAIL_HMAC", "_KEY=", "Zq8vN2xLmP4rT7yU9"), "secret-assignment"],
    ["unquoted yaml value", j("  client_", "secret: ", "Zq8vN2xLmP4rT7yU9"), "secret-assignment"],
    ["quoted metrics token", j("METRICS", '_TOKEN="', "Zq8vN2xLmP4rT7yU9", '"'), "secret-assignment"],
    ["base32 secret", j('const sec', 'ret = "', "JBSWY3DPEHPK3PXPJBSW", '"'), "secret-assignment"],
    ["real value after an allowed one", j("postgres://a:dev_app_pw@localhost/x postgres", "://a:", "Zq8vN2xLm@prod.internal.net/x"), "connection-string"],
    ["secret far into a long line", j(" ".repeat(5000), "AK", "IA", "ABCDEFGHIJKLMNOP"), "aws-access-key"],
  ])("finds %s and masks it", (_n, line, rule) => {
    const f = scanLine(line);
    expect(f.map((x: { rule: string }) => x.rule)).toContain(rule);
    if (rule !== "private-key") for (const x of f) expect(x.masked).not.toContain(line.slice(-12));
  });

  it.each([
    "DATABASE_URL=postgres://iem_app:dev_app_pw@localhost:5432/iem",
    'const password = "MatKhauMau#2026";',
    "const secret = process.env.SECRET_VALUE_FROM_ENV_X;",
    'apiKey: "your-api-key-goes-here-1234"',
    'const token = "<paste-a-token-here-please>";',
    "const token = tokenFromRequestHeaders2;",
    "AUTH_EMAIL_HMAC_KEY: local-compose-only-email-hmac-key-not-secret",
    "url: https://user:pass@example.com/x",
  ])("allows the documented fake or placeholder: %s", (line) => {
    expect(scanLine(line)).toEqual([]);
  });

  it("flags .env and key files, not the template", () => {
    expect(checkFileName(".env.local")).toHaveLength(1);
    expect(checkFileName("infra/azure/prod.tfvars")).toHaveLength(1);
    expect(checkFileName("deploy/server.pem")).toHaveLength(1);
    expect(checkFileName("imports/danh-sach.xlsx")).toHaveLength(1);
    expect(checkFileName(".env.example")).toEqual([]);
    expect(checkFileName("src/app/page.tsx")).toEqual([]);
  });
});
