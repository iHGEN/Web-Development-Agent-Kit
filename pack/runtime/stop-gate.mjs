#!/usr/bin/env node
// Claude Code Stop hook. When Claude says a tracked task is finished but the
// completion gate disagrees, send it back once with the exact missing proof.
// Setup is explicit: node .agent-core/bin/stop-gate.mjs --install | --uninstall
import fs from "node:fs";
import path from "node:path";
import { evaluateQuality } from "./quality-pipeline.mjs";

const HOOK_ARG = "${CLAUDE_PROJECT_DIR}/.agent-core/bin/stop-gate.mjs";
const OPEN = new Set(["QUEUED", "DISCOVERING", "PLANNING", "IMPLEMENTING", "TESTING", "REVIEWING", "FIXING", "VALIDATING"]);
// A heuristic, on purpose: the DONE gate is the guarantee, this is the reminder.
const CLAIM = /\b(done|finished|completed?|implemented|fixed|all set|ready to (use|merge|review))\b|تم(ت)?\s|انتهيت|اكتمل|أنجزت|جاهز/i;
const HONEST = /\b(not|isn['’]t|aren['’]t|hasn['’]t|haven['’]t|never)\s+(\w+\s+){0,2}(done|finished|completed?|implemented|fixed|ready)\b|\b(unfinished|incomplete|not yet|still (need|have|missing))\b|لم (يكتمل|أنته|ينته)|غير مكتمل/i;

// Very short IDs such as "A" are ordinary words, so they are not treated as names.
function mentions(message, id) {
  const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return String(id).length > 2 && new RegExp(`(^|[^\\w-])${escaped}($|[^\\w-])`, "i").test(message);
}

export function stopDecision(project, input) {
  if (input.stop_hook_active) return null;
  const message = String(input.last_assistant_message || "");
  if (!CLAIM.test(message) || HONEST.test(message)) return null;
  const jobs = path.join(project, ".agent-core", "state", "jobs");
  if (!fs.existsSync(jobs)) return null;
  const all = fs.readdirSync(jobs).filter(name => name.endsWith(".json")).map(name => JSON.parse(fs.readFileSync(path.join(jobs, name), "utf8")));
  // This session's own tasks first. Otherwise only tasks that no session is known to own.
  const mine = all.filter(job => input.session_id && job.sessions?.includes(input.session_id));
  let pool = mine.length ? mine : all.filter(job => !job.sessions?.length);
  const tracked = job => OPEN.has(job.status) && (job.proof?.required || job.pr_bound);
  // The task that Claude names outranks session ownership.
  const named = all.filter(job => mentions(message, job.task_id));
  if (named.length) pool = pool.filter(job => named.includes(job));
  const open = pool.filter(tracked);
  const conflict = named.length > 0 && !pool.length && named.some(tracked);
  if (!open.length && !conflict) return null;
  // Never point at a task that may belong to someone else's work.
  if (conflict || open.length > 1) return { decision: "block", reason: "Web Kit: you said the work is finished, but it is unclear which tracked task you mean, or it belongs to another session.\n"
    + "If this was a tracked task, run work-progress.mjs report --task-id <your task> and finish what it lists. If it was not, say so and stop." };
  const task = open[0];
  const verdict = evaluateQuality(task, project);
  const missing = verdict.ok ? ["Everything is proven, but the task is not closed. Record final validation and mark it DONE."] : verdict.reasons;
  return { decision: "block", reason: `Web Kit: you said the work is finished, but task ${task.task_id} is not proven yet:\n- ${missing.join("\n- ")}\n`
    + "Finish these now. If you cannot, tell the user plainly what is not finished and why." };
}

function settings(project, install) {
  const file = path.join(project, ".claude", "settings.json");
  let current = {};
  if (fs.existsSync(file)) {
    try { current = JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { throw new Error(".claude/settings.json is not valid JSON; it was left unchanged."); }
  }
  const groups = current.hooks?.Stop ?? [];
  if (!current || typeof current !== "object" || Array.isArray(current) || !Array.isArray(groups)) throw new Error(".claude/settings.json has an unexpected shape; it was left unchanged.");
  const ours = hook => Array.isArray(hook?.args) && hook.args.includes(HOOK_ARG);
  const kept = groups.map(group => Array.isArray(group?.hooks) ? { ...group, hooks: group.hooks.filter(hook => !ours(hook)) } : group)
    .filter((group, index) => !Array.isArray(group?.hooks) || group.hooks.length || !groups[index].hooks.length);
  if (install) kept.push({ hooks: [{ type: "command", command: "node", args: [HOOK_ARG], timeout: 60 }] });
  const hooks = { ...current.hooks, Stop: kept };
  if (!kept.length) delete hooks.Stop;
  const next = { ...current, hooks };
  if (!Object.keys(hooks).length) delete next.hooks;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + ".tmp-" + process.pid;
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n");
  fs.renameSync(temporary, file);
  console.log(install ? "Stop gate added to .claude/settings.json. Other settings were kept." : "Stop gate removed from .claude/settings.json.");
}

const args = process.argv.slice(2);
try {
  if (args.includes("--install") || args.includes("--uninstall")) {
    const at = args.indexOf("--project");
    settings(path.resolve(at >= 0 ? args[at + 1] : "."), args.includes("--install"));
  } else {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    const decision = stopDecision(path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || "."), input);
    if (decision) process.stdout.write(JSON.stringify(decision) + "\n");
  }
} catch (error) {
  // A broken reminder must not trap the user; DONE stays gated regardless.
  console.error("Web Kit stop gate: " + error.message);
  process.exitCode = 1;
}
