// Server time of the two owner overview pages over HTTP (issue #501), against a running local production build
// (`pnpm build`, then `PORT=3111 APP_ROOT_DOMAIN=localhost:3111 TRUSTED_PROXY_HOPS=0 AUTH_EMAIL_HMAC_KEY=<32+ chars> pnpm start`)
// with the data of perf-seed.mts. LOCAL, NON-PRODUCTION ONLY: it creates two staff sessions directly in the local
// database (owner, branch manager of branch 1) instead of signing in, and refuses any other database host.
//
// Usage: pnpm db:perf-http [--base=http://perf-mau.localhost:3111] [--runs=5]
import http from "node:http";
import { createDb } from "../../src/db/client";
import { anonymousContext } from "../../src/db/context";
import { withTenant } from "../../src/db/tenant";
import { SESSION_COOKIE } from "../../src/lib/auth/config";
import { createSession } from "../../src/lib/auth/session";
import { ownerUrl } from "./shared.mts";
import { assertLocalOnly, PERF_TENANT } from "./perf-common.mts";

const url = ownerUrl();
assertLocalOnly(url);
const arg = (name: string, fallback: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const base = arg("base", "http://perf-mau.localhost:3111");
const runs = Number(arg("runs", "5"));
const t = PERF_TENANT;
if (!new URL(base).hostname.endsWith("localhost")) throw new Error("Refusing to measure a host that is not *.localhost.");

const { db, close } = createDb(url, { max: 1 });
const tokens: Record<string, string> = {};
for (const [who, userId] of [["owner", t.owner.id], ["branch manager", t.manager.id]] as const) {
  tokens[who] = (await withTenant(anonymousContext(t.id), (tx) => createSession(tx, { tenantId: t.id, userId, ip: null, userAgent: "perf-http" }), db)).token;
}
await close();

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
console.log("| Page | First run (total) | Median total | Min | Max | Median first byte | Status |\n|---|---|---|---|---|---|---|");
for (const who of ["owner", "branch manager"]) {
  for (const path of ["/staff/overview/money", "/staff/overview/students"]) {
    // node:http with a Host header: the center is chosen by subdomain and not every resolver knows *.localhost.
    const once = () =>
      new Promise<{ total: number; firstByte: number; status: number; size: number; rendered: boolean }>((resolve, reject) => {
        const start = performance.now();
        const u = new URL(base + path);
        const req = http.request({ host: "127.0.0.1", port: u.port, path: u.pathname, headers: { host: u.host, cookie: `${SESSION_COOKIE}=${tokens[who]}` } }, (res) => {
          const firstByte = performance.now() - start;
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            // The page header's test id proves the dashboard rendered (not a refusal or an error page).
            resolve({ total: performance.now() - start, firstByte, status: res.statusCode ?? 0, size: body.length, rendered: body.includes(path.endsWith("money") ? "money-header" : "students-header") });
          });
        });
        req.on("error", reject);
        req.end();
      });
    const first = await once();
    const rs = [];
    for (let i = 0; i < runs; i++) rs.push(await once());
    console.log(`| ${path}, ${who} | ${fmt(first.total)} | ${fmt(median(rs.map((r) => r.total)))} | ${fmt(Math.min(...rs.map((r) => r.total)))} | ${fmt(Math.max(...rs.map((r) => r.total)))} | ${fmt(median(rs.map((r) => r.firstByte)))} | ${first.status}, ${first.rendered ? "dashboard rendered" : "NOT RENDERED"} (${first.size} bytes) |`);
  }
}
