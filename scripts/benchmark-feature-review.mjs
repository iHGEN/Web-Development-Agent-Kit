#!/usr/bin/env node
// --packets prints just the paired prompts. --live starts two billable or
// subscription-consuming sessions. --live --repeat 2 uses four in ABBA order.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { makePackets } from "./feature-review-fixture.mjs";

const usage = "Usage: node scripts/benchmark-feature-review.mjs --packets | --live [--repeat 2]";
const disabled = ["hooks", "apps", "plugins", "shell_snapshot", "shell_snapshot_v2", "shell_tool",
  "unified_exec", "multi_agent", "multi_agent_v2", "memories", "image_generation", "view_image",
  "skill_search", "skill_mcp_dependency_install", "sleep_tool"];
const args = ["--ask-for-approval", "never", ...disabled.flatMap(key => ["-c", `features.${key}=false`]),
  "-c", "notify=[]", "-c", 'web_search="disabled"', "exec", "--ignore-user-config", "--strict-config",
  "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--json", "-"];

// Keep provider responses out of both diagnostic messages and result files.
// A missing verdict or duplicate line receives no credit. This measures
// classification, not whether the reviewer gave the right explanation.
export function measure(stdout, packets) {
  let answer, completion;
  for (const line of stdout.split(/\r?\n/).filter(s => s.trim())) {
    let event;
    try { event = JSON.parse(line); } catch { throw new Error("Malformed provider event."); }
    if (["error", "turn.failed"].includes(event?.type)) throw new Error("Provider failed.");
    if (event?.type?.startsWith("item.") && !["agent_message", "reasoning"].includes(event.item?.type)) {
      throw new Error("Unexpected activity in a text-only review.");
    }
    if (event?.type === "item.completed" && event.item.type === "agent_message") answer = event.item.text;
    if (event?.type === "turn.completed") {
      if (completion) throw new Error("Expected a single completed turn.");
      completion = event;
    }
  }
  if (!completion || typeof answer !== "string" || !answer.trim()) throw new Error("Incomplete review.");
  const count = key => {
    const n = completion.usage?.[key];
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  const input_tokens = count("input_tokens"), output_tokens = count("output_tokens");
  const total = input_tokens === null || output_tokens === null ? null : input_tokens + output_tokens;
  const rows = answer.split(/\r?\n/).map(s => s.trim().match(/^PR-(\d+)\s*\|\s*(BUG|OK)\s*\|\s*\S/));
  const scores = packets.map(({ id, expected }) => {
    const matches = rows.filter(row => row && row[1] === String(id));
    const verdict = matches.length === 1 ? matches[0][2] : null;
    return { id, expected, verdict, correct: verdict === expected };
  });
  return { input_tokens, output_tokens, cached_input_tokens: count("cached_input_tokens"),
    total_tokens: Number.isSafeInteger(total) ? total : null, correct: scores.filter(s => s.correct).length, scores };
}

export function benchmark(argv, launch = spawnSync) {
  const { values: flags } = parseArgs({ args: argv, options: {
    packets: { type: "boolean" }, live: { type: "boolean" }, repeat: { type: "string" },
  } });
  if (Boolean(flags.packets) === Boolean(flags.live) || (flags.repeat !== undefined && (!flags.live || !["1", "2"].includes(flags.repeat)))) {
    throw new Error(usage);
  }
  const packets = makePackets();
  const prompts = Object.fromEntries(["full", "focused"].map(key => [key, packets.map(p => p[key]).join("\n\n")]));
  if (flags.packets) return prompts;
  const order = flags.repeat === "2" ? ["full", "focused", "focused", "full"] : ["full", "focused"];
  const sessions = [];
  for (const arm of order) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "feature-bench-"));
    try {
      const start = performance.now();
      const child = launch("codex", args, { cwd, shell: false, input: prompts[arm], encoding: "utf8",
        windowsHide: true, timeout: 180000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 });
      const elapsed_ms = Math.round(performance.now() - start);
      if (child.error || child.status !== 0) throw new Error("Codex unavailable.");
      sessions.push({ arm, elapsed_ms, ...measure(child.stdout, packets) });
    } catch {
      return { sessions, failed_arm: arm, error: "No valid text-only review. Check CLI, sign-in and policy support. No retry." };
    } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  }
  return { sessions };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = benchmark(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (result.error) process.exitCode = 1;
  } catch {
    console.error(usage);
    process.exitCode = 2;
  }
}
