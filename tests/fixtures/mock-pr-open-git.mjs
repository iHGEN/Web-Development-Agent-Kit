#!/usr/bin/env node
// Offline transport adapter only. Production still validates real effective URLs.
// Real Git does all repository work. Only this fixture's exact bare-remote URL is
// presented as its intended HTTPS identity; any other effective URL passes through.
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
let start = 0;
while (args[start] === "-c" || args[start] === "-C") start += 2;
const operation = args.slice(start);
const effectiveUrl = operation[0] === "remote" && operation[1] === "get-url";
const isPush = operation[0] === "push";
const log = process.env.WEB_KIT_PR_TEST_GIT_LOG;
if (log && (effectiveUrl || isPush)) fs.appendFileSync(log, `${JSON.stringify({ args, operation, cwd: process.cwd() })}\n`);
const result = spawnSync("git", args, { cwd: process.cwd(), env: process.env, input: fs.readFileSync(0),
  timeout: 50000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
if (result.error) {
  console.error(`Offline Git fixture failed: ${result.error.message}`);
  process.exit(25);
}
let output = result.stdout;
if (effectiveUrl && result.status === 0) {
  const urls = result.stdout.toString("utf8").trim().split(/\r?\n/);
  const expectedTransport = process.env.WEB_KIT_PR_TEST_REMOTE;
  if (expectedTransport && urls.length === 1 && urls[0] === expectedTransport) {
    output = Buffer.from("https://github.com/example/project.git\n");
  }
}
if (output?.length) process.stdout.write(output);
if (result.stderr?.length) process.stderr.write(result.stderr);
if (result.signal) console.error(`Offline Git fixture terminated by ${result.signal}.`);
process.exit(result.status ?? 1);
