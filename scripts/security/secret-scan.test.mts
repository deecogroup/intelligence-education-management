import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

describe("secret-scan run on a repository never passes silently", () => {
  const scriptDir = fileURLToPath(new URL(".", import.meta.url));
  let dir: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.example", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  const scan = (script = join(scriptDir, "secret-scan.mjs")) => spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8" });
  /** Commit a file, then delete it, so only the history holds it. */
  const commitAndDelete = (name: string, content: string) => {
    writeFileSync(join(dir, name), content);
    git("add", "-A");
    git("commit", "-qm", "add");
    git("rm", "-q", name);
    git("commit", "-qm", "remove");
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "secret-scan-"));
    git("init", "-q");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reports clean on a clean history", () => {
    commitAndDelete("a.txt", "nothing here\n");
    const r = scan();
    expect(r.stdout).toContain("2 commits");
    expect(r.status).toBe(0);
  });

  it.each(["danh sách.xlsx", 'a"b.xlsx'])("finds a deleted customer file whose name git would quote: %s", (name) => {
    commitAndDelete(name, "x");
    expect(scan().status).toBe(1);
  });

  it("finds a deleted secret after a lone carriage return", () => {
    commitAndDelete("a.txt", j("first\rid = AK", "IA", "ABCDEFGHIJKLMNOP\n"));
    const r = scan();
    expect(r.stdout).toContain("[aws-access-key]");
    expect(r.status).toBe(1);
  });

  it.each(["a.dat", "a.bin"])("scans %s, marked -diff or binary in .gitattributes", (name) => {
    writeFileSync(join(dir, ".gitattributes"), "*.dat -diff\n*.bin binary\n");
    commitAndDelete(name, j("id = AK", "IA", "ABCDEFGHIJKLMNOP\n"));
    const r = scan();
    expect(r.stdout).toContain("[aws-access-key]");
    expect(r.status).toBe(1);
  });

  it("scans an added line whose content starts with ++", () => {
    commitAndDelete("a.txt", j("++ id = AK", "IA", "ABCDEFGHIJKLMNOP\n"));
    const r = scan();
    expect(r.stdout).toContain("[aws-access-key]");
    expect(r.status).toBe(1);
  });

  it("still runs when started through a symlinked path", () => {
    commitAndDelete("server.pem", "x");
    symlinkSync(scriptDir, join(dir, "link"));
    expect(scan(join(dir, "link", "secret-scan.mjs")).status).toBe(1);
  });

  it("fails when the history cannot be read", () => {
    commitAndDelete("a.txt", "nothing here\n");
    const blob = git("rev-parse", "HEAD~1:a.txt").toString().trim();
    rmSync(join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    const r = scan();
    expect(r.stdout).not.toContain("clean");
    expect(r.status).toBe(2);
  });
});
