// Secret scanner (issue #187 AC3). Pure Node, no network, no dependencies: runs in CI and locally.
//
//   node scripts/security/secret-scan.mjs                 working tree (tracked + untracked, not ignored) and all history
//   node scripts/security/secret-scan.mjs --tree-only     working tree only
//   node scripts/security/secret-scan.mjs --history-only  history only
//   node scripts/security/secret-scan.mjs --require-full-history   fail on a shallow clone (CI: fetch-depth 0)
//
// It looks at: private keys, cloud and vendor tokens, connection strings with a password, long
// literal values assigned to secret-like names, .env files and key/certificate/customer files
// that were ever committed. Findings are printed MASKED (never the secret) with file, line and
// commit. Exit code 1 when anything is found. Known fake values (the documented local-development
// passwords, example.com, placeholders) are allowed; see ALLOW_VALUE below. Extend the allowlist
// here, in review, never by weakening a rule.
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

/** @type {{ id: string, re: RegExp, group?: number }[]} */
export const RULES = [
  { id: "private-key", re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { id: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: "stripe-key", re: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "sentry-dsn", re: /https:\/\/[0-9a-f]{20,}@[a-z0-9.-]*sentry\.io\/\d+/ },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { id: "azure-storage-key", re: /(?:AccountKey|SharedAccessKey)=[A-Za-z0-9+/=]{30,}/ },
  { id: "azure-sas-signature", re: /[?&]sig=[A-Za-z0-9%+/=]{30,}/ },
  { id: "bearer-token", re: /\bBearer\s+([A-Za-z0-9._~+/-]{30,})/, group: 1 },
  // scheme://user:password@host  (database, broker, smtp, http)
  { id: "connection-string", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqps?|smtps?|https?):\/\/[^\s:/@'"`]+:([^\s@'"`]{3,})@([^\s/'"`:?]+)/, group: 1 },
  // name = "long literal"  where the name says it is a secret
  {
    id: "secret-assignment",
    re: /\b[A-Za-z0-9_.-]*(?:secret|passwd|password|api[_-]?key|access[_-]?key|auth[_-]?token|private[_-]?key|client[_-]?secret|webhook[_-]?url)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["'`]([^"'`\s${}]{16,})["'`]/i,
    group: 1,
  },
];

/** A matched value that is clearly a placeholder or a documented fake. */
const ALLOW_VALUE =
  /^(?:dev_(?:app|owner)_pw|MatKhauMau#2026)$|^A?MatKhau(?:Cu|Moi|-)|^sai-mat-khau|^https?:\/\/(?:127\.0\.0\.1|localhost)|^abcdefghijklmnop|example|placeholder|changeme|change-me|your[-_]|xxxx|\*{3,}|<[^>]+>|\$\{|process\.env|fake|dummy|sample|redacted|not-a-secret|test[-_]?(?:secret|key|token|password)|^(?:secret|password|token)$/i;
const ALLOW_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\]|db|postgres|app|host|hostname|example\.(?:com|org|test)|[a-z0-9.-]*\.example|[a-z0-9.-]*\.invalid|[a-z0-9.-]*\.test)$/i;

/** File names that must never be committed (the .env.example template is fine). */
export const FORBIDDEN_FILES = [
  { id: "env-file", re: /(^|\/)\.env(?:\.(?!example$|sample$|template$)[^/]*)?$/ },
  { id: "key-or-certificate-file", re: /\.(?:pem|key|pfx|p12|jks|keystore|ppk)$|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa)$/ },
  { id: "customer-file (Excel or database dump)", re: /\.(?:xlsx|xls|xlsm|sql\.gz|dump|bak)$/i },
  { id: "terraform-state-or-vars", re: /\.tfstate(?:\.backup)?$|(^|\/)[^/]*\.tfvars$/ },
];
/** Paths where a matching file name is expected (generated fakes, test fixtures). */
const ALLOW_FILE = /^(?:tests\/fixtures\/|scripts\/fixtures\/|public\/templates\/)/;

const SKIP_CONTENT = /(?:^|\/)(?:pnpm-lock\.yaml|node_modules\/|\.next\/|package-lock\.json)|\.(?:png|jpe?g|gif|webp|ico|woff2?|pdf|zip|gz|xlsx)$/i;

/** Mask a secret: first 2 characters and the length only. */
export const mask = (v) => `${v.slice(0, 2)}${"*".repeat(4)} (${v.length} chars)`;

/**
 * Scan one line. Returns findings { rule, masked }.
 * A line with `secret-scan:ignore` is skipped (use sparingly, with a reason on the same line).
 */
export function scanLine(line) {
  if (line.length > 2000 || line.includes("secret-scan:ignore")) return [];
  const out = [];
  for (const rule of RULES) {
    const m = rule.re.exec(line);
    if (!m) continue;
    const value = rule.group ? m[rule.group] : m[0];
    if (rule.id === "connection-string" && (ALLOW_HOST.test(m[2]) || ALLOW_VALUE.test(value))) continue;
    if (rule.id === "secret-assignment" && (ALLOW_VALUE.test(value) || /^[A-Z][A-Z0-9_]*$/.test(value) || /^[a-z]+(?:[A-Z][a-z]+)+$/.test(value))) continue;
    if (rule.id !== "connection-string" && rule.id !== "secret-assignment" && ALLOW_VALUE.test(value)) continue;
    out.push({ rule: rule.id, masked: rule.id === "private-key" ? m[0] : mask(value) });
  }
  return out;
}

export function checkFileName(path) {
  if (ALLOW_FILE.test(path)) return [];
  return FORBIDDEN_FILES.filter((f) => f.re.test(path)).map((f) => ({ rule: f.id, masked: path }));
}

const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });

function scanTree(findings) {
  const files = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
  for (const file of files) {
    for (const f of checkFileName(file)) findings.push({ where: "tree", file, ...f });
    if (SKIP_CONTENT.test(file)) continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue; // deleted or unreadable
    }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      for (const f of scanLine(line)) findings.push({ where: "tree", file, line: i + 1, ...f });
    });
  }
  return files.length;
}

async function scanHistory(findings) {
  const commits = new Set();
  const child = spawn("git", ["log", "--all", "--no-color", "--no-ext-diff", "--no-renames", "-p", "-U0", "--format=%x00%H"], { stdio: ["ignore", "pipe", "inherit"] });
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let commit = "";
  let file = "";
  let lineNo = 0;
  const seen = new Set();
  for await (const raw of rl) {
    if (raw.startsWith("\0")) {
      commit = raw.slice(1, 13);
      commits.add(commit);
      continue;
    }
    if (raw.startsWith("diff --git ")) {
      file = raw.split(" b/").pop() ?? "";
      for (const f of checkFileName(file)) {
        const key = `${f.rule}|${file}|${commit}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({ where: `history ${commit}`, file, ...f });
        }
      }
      continue;
    }
    if (raw.startsWith("@@")) {
      lineNo = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0) - 1;
      continue;
    }
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      lineNo++;
      if (SKIP_CONTENT.test(file)) continue;
      for (const f of scanLine(raw.slice(1))) {
        // The same secret on the same file line in many commits is one finding.
        const key = `${f.rule}|${file}|${f.masked}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({ where: `history ${commit}`, file, line: lineNo, ...f });
      }
    }
  }
  await new Promise((r) => child.on("close", r));
  return commits.size;
}

export async function main(argv) {
  const treeOnly = argv.includes("--tree-only");
  const historyOnly = argv.includes("--history-only");
  const findings = [];
  const shallow = git(["rev-parse", "--is-shallow-repository"]).trim() === "true";
  if (shallow && argv.includes("--require-full-history")) {
    console.error("secret-scan: shallow clone, history is incomplete. Use fetch-depth: 0 in CI.");
    return 2;
  }
  let files = 0;
  let commits = 0;
  if (!historyOnly) files = scanTree(findings);
  if (!treeOnly) commits = await scanHistory(findings);
  console.log(`secret-scan: ${files} working-tree files, ${commits} commits${shallow ? " (SHALLOW clone: older history not scanned)" : ""}`);
  for (const f of findings) console.log(`  [${f.rule}] ${f.file}${f.line ? `:${f.line}` : ""} ${f.where} ${f.masked}`);
  console.log(findings.length ? `secret-scan: ${findings.length} finding(s)` : "secret-scan: clean");
  return findings.length ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
