// Runs the production build the same way the Docker image does (standalone server).
import { cpSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";

const dir = ".next/standalone";
if (!existsSync(`${dir}/server.js`)) {
  console.error("No standalone build found. Run `pnpm build` first.");
  process.exit(1);
}
cpSync(".next/static", `${dir}/.next/static`, { recursive: true });
if (existsSync("public")) cpSync("public", `${dir}/public`, { recursive: true });

const child = spawn(process.execPath, [`${dir}/server.js`], { stdio: "inherit", env: process.env });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
