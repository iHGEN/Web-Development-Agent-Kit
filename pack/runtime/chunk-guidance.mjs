// Resolve the next chunk from installed skills. Never load a catalog or a graph
// into a prompt, and never treat a previously clean graph as current evidence.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const gate = fileURLToPath(new URL("../rules/graphify-refresh.mjs", import.meta.url));
const graphState = ".agent-core/state/graphify.json";
const standard = status => ({ status, action: "Use targeted source search." });
function read(project, file) {
  try {
    const target = path.join(project, file);
    const stat = fs.lstatSync(target);
    if (stat.isFile() && stat.size <= 1024 * 1024) return JSON.parse(fs.readFileSync(target, "utf8")) ?? {};
  } catch { /* Optional installation metadata. */ }
  return {};
}

const byExtension = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", cs: "csharp", kt: "kotlin", rb: "ruby", rs: "rust", tf: "terraform",
  md: "documentation", gql: "graphql", scss: "css"
};
function relevantSkills(project, { title = "", files = [], skills = [] }) {
  const installed = path.join(project, ".agents", "skills");
  const selected = new Set(skills);
  const text = [title, ...files].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const words = "-" + text.replace(/[^a-z0-9]+/g, "-") + "-";
  try {
    if (fs.lstatSync(path.join(project, ".agents")).isSymbolicLink() || !fs.lstatSync(installed).isDirectory()) return [];
    // Exact installed skill names cover frameworks and project-specific additions.
    const names = fs.readdirSync(installed, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[\w-]+$/.test(entry.name)).map(entry => entry.name).sort();
    for (const name of names) if (name.length > 2 && words.includes("-" + name + "-")) selected.add(name);
    if (/\b(web ?sockets?|socket\.io|signalr|reconnect|realtime)\b/.test(text)) selected.add("websockets");
    if (/\b(auth|login|signin|authentication|authorization)\b/.test(text)) selected.add("security-baseline");
    if (/\b(tests?|spec)\b/.test(text)) selected.add("testing-strategy");
    if (/\.github\/workflows\//.test(text)) selected.add("github-actions");
    if (/\b(dockerfile|docker[-.]compose|compose\.ya?ml)\b/.test(text)) selected.add("docker");
    if (/\.[jt]sx\b/.test(text)) selected.add("react");
    for (const file of files) {
      const ext = path.extname(file).slice(1).toLowerCase();
      selected.add(byExtension[ext] || ext);
    }
    const result = [];
    for (const name of selected) {
      if (!names.includes(name)) continue;
      const rel = ".agents/skills/" + name + "/SKILL.md";
      if (fs.lstatSync(path.join(project, rel), { throwIfNoEntry: false })?.isFile()) result.push(rel);
      if (result.length === 3) break;
    }
    return result;
  } catch { return []; }
}

function graphAdvice(project, { taskId, graphify = true }) {
  if (!graphify || process.env.WEB_KIT_DISABLE_GRAPHIFY === "1") return standard("disabled");
  try {
    if (!fs.lstatSync(path.join(project, "graphify-out")).isDirectory()
      || !fs.lstatSync(path.join(project, "graphify-out/graph.json")).isFile()) return standard("unavailable");
  } catch { return standard("unavailable"); }
  const cfg = read(project, ".agent-kit.json");
  if (cfg.graphify === false || cfg.graphify?.enabled === false) return standard("disabled");
  const state = read(project, graphState);
  if (state.fallback_for_task && state.fallback_task_id === taskId) return standard("fallback");
  const task = /^[\w.-]{1,120}$/.test(taskId || "") ? " --task-id " + taskId : "";
  return {
    status: "check-required",
    action: `Before relationship queries run node .agent-core/rules/graphify-refresh.mjs --state-only --project .${task} and require a clean result. Verify source.`
  };
}

export function chunkGuidance(project, options = {}) {
  return { skills: relevantSkills(project, options), graph: graphAdvice(project, options) };
}

export function refreshChunkGraph(project, options = {}) {
  const advice = graphAdvice(project, options);
  if (advice.status !== "check-required") return advice;
  if (!options.files?.length) return standard("skipped");
  const timeout = Math.min(300, Math.max(1, Number(process.env.WEB_KIT_GRAPHIFY_TIMEOUT) || 30));
  const args = [gate, "--project", path.resolve(project), "--state-only", "--chunk-files", "--timeout", String(timeout)];
  if (options.taskId) args.push("--task-id", options.taskId);
  const run = spawnSync(process.execPath, args, {
    input: JSON.stringify(options.files), encoding: "utf8", windowsHide: true,
    timeout: (timeout + 5) * 1000, maxBuffer: 256 * 1024
  });
  if (run.status === 0 && run.stdout.trim() === "skip-non-source") return standard("skipped");
  if (run.status === 4) return { status: "protected", action: "Auto-refresh could modify protected files. Use targeted source search." };
  const state = read(project, graphState);
  if (run.error || run.status !== 0 || !state.graph_ready || state.fallback_for_task
    || state.routing_mode !== "graphify-assisted" || state.dirty !== false
    || !state.current_fingerprint || state.last_successful_fingerprint !== state.current_fingerprint) return standard("fallback");
  return { status: state.last_refresh_status === "success" ? "refreshed" : "clean",
    action: "Check relationships as needed and verify against current source." };
}
