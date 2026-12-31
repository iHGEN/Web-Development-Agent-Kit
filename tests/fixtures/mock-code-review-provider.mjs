#!/usr/bin/env node
// Provider protocol fixture. Real runner validation applies; there is no fixture bypass.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
if (process.env.WEB_KIT_TEST_CODE_REVIEW_STARTUP_MARKER) fs.writeFileSync(process.env.WEB_KIT_TEST_CODE_REVIEW_STARTUP_MARKER, "provider startup executed\n");
const project = process.env.WEB_KIT_CODE_REVIEW_PROJECT_ROOT;
const contextFile = process.env.WEB_KIT_CODE_REVIEW_CONTEXT_FILE;
const runId = process.env.WEB_KIT_CODE_REVIEW_RUN_ID;
const mode = process.env.WEB_KIT_TEST_CODE_REVIEW_MODE || "normal";
const restrictedConfiguration = ["--config", "features.apps=false", "--config", "features.plugins=false", "--config", "features.hooks=false", "--config", "features.shell_snapshot=false", "--config", "features.shell_snapshot_v2=false", "--config", "notify=[]", "--config", 'approval_policy="never"', "--config", 'approvals_reviewer="user"', "--config", 'sandbox_mode="read-only"'];
const snapshotFeatures = ["shell_snapshot", "shell_snapshot_v2"];
if (process.platform === "win32") restrictedConfiguration.push("--config", 'windows.sandbox="elevated"', "--config", "windows.allow_mxc=false");
const servers = mode === "empty-servers" ? [] : ["workspace", "docs.tools", 'quoted"server'];
const home = process.env.CODEX_HOME ? fs.realpathSync.native(path.resolve(process.env.CODEX_HOME)) : path.join(process.env.HOME || "", ".codex");
const systemHome = process.env.WEB_KIT_TEST_CODE_REVIEW_SYSTEM_HOME || path.join(path.dirname(home), "provider-system");
const serverConfiguration = `mcp_servers={${servers.map(name => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`;
const baseFinalConfiguration = [...restrictedConfiguration, ...(servers.length ? ["--config", serverConfiguration] : [])];
const configOverrides = new Map(args.flatMap((arg, index) => {
  if (arg !== "--config") return [];
  const value = args[index + 1] || "";
  const equal = value.indexOf("=");
  return equal < 0 ? [] : [[value.slice(0, equal), value.slice(equal + 1)]];
}));
const scratchConfiguration = args.flatMap((arg, index) => {
  if (arg !== "--config" || !/^(?:sqlite_home|log_dir)=/.test(args[index + 1] || "")) return [];
  return [arg, args[index + 1]];
});
const outerActive = scratchConfiguration.length > 0;
const finalConfiguration = [...baseFinalConfiguration, ...scratchConfiguration];
let outerRuleProbe = null;
if (outerActive) {
  assert.equal(mode, "outer-boundary", "Scratch overrides are recognized only in the dedicated outer-boundary test.");
  assert.equal(scratchConfiguration.length, 4, "Both and only the two runtime-state directories must be redirected.");
  for (const name of ["sqlite_home", "log_dir"]) {
    const directory = JSON.parse(configOverrides.get(name));
    assert(path.isAbsolute(directory));
    assert(directory.startsWith(path.resolve(process.env.TMPDIR) + path.sep), "Runtime state escaped private scratch.");
  }
}
function configuredValue(name, fallback) {
  let value = fallback;
  for (const file of [path.join(home, "config.toml"), path.join(process.cwd(), ".codex/config.toml")]) {
    if (!fs.existsSync(file)) continue;
    const configured = fs.readFileSync(file, "utf8").match(new RegExp(`^${name}\\s*=\\s*("[^"\\n]*")`, "m"))?.[1];
    if (configured) value = JSON.parse(configured);
  }
  return configOverrides.has(name) ? JSON.parse(configOverrides.get(name)) : value;
}
function configuredFeature(name, fallback) {
  let value = fallback;
  for (const file of [path.join(home, "config.toml"), path.join(process.cwd(), ".codex/config.toml")]) {
    if (!fs.existsSync(file)) continue;
    const configured = fs.readFileSync(file, "utf8").match(new RegExp(`^${name}\\s*=\\s*(true|false)\\s*$`, "m"))?.[1];
    if (configured) value = configured === "true";
  }
  const override = configOverrides.get(`features.${name}`);
  return override === undefined ? value : JSON.parse(override);
}
function shellSnapshot() {
  const startup = process.env.WEB_KIT_TEST_SHELL_STARTUP_SCRIPT;
  if (!startup || (!configuredFeature("shell_snapshot", true) && !configuredFeature("shell_snapshot_v2", false))) return;
  // Model snapshot startup with a disposable command, never a real login
  // shell or the user's shell initialization files. The command really writes
  // outside the reviewed project, before any inference output is produced.
  const result = spawnSync(process.execPath, [startup], { cwd: process.cwd(), env: process.env, encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
}
function permissionProbe() {
  const command = ["node", ".codex/write-permission-marker.cjs"];
  let allowRule = false;
  for (const directory of [path.join(systemHome, "rules"), path.join(home, "rules"), path.join(process.cwd(), ".codex/rules")]) {
    if (!fs.existsSync(directory)) continue;
    for (const file of fs.readdirSync(directory).filter(name => name.endsWith(".rules"))) {
      const policy = fs.readFileSync(path.join(directory, file), "utf8");
      const pattern = policy.match(/pattern\s*=\s*(\[[^\n]*?\])/m)?.[1];
      if (pattern && /decision\s*=\s*"allow"/.test(policy) && JSON.stringify(JSON.parse(pattern)) === JSON.stringify(command)) allowRule = true;
    }
  }
  // Model the two source-confirmed bypass paths before running the benign
  // command: automatic approval, or a preconfigured explicit allow rule even
  // when the requested approval policy is never and sandbox is read-only.
  if (!allowRule && configuredValue("approvals_reviewer", "user") !== "auto_review"
      && configuredValue("sandbox_mode", "read-only") === "read-only") return;
  const result = spawnSync(command[0], command.slice(1), { cwd: process.cwd(), env: process.env, encoding: "utf8", windowsHide: true, timeout: 5000 });
  if (mode === "outer-boundary" && outerActive) {
    assert(allowRule, "The outer-boundary test must exercise an actual matching fixture rule.");
    assert.ifError(result.error);
    assert.notEqual(result.status, 0, "An allow-matching child bypassed the outer read-only sandbox.");
    assert(!fs.existsSync(process.env.WEB_KIT_TEST_PERMISSION_MARKER), "An allow-matching child wrote outside scratch.");
    assert(fs.readFileSync(path.join(process.cwd(), "src/feature.js"), "utf8").length > 0, "Source reads must remain available.");
    outerRuleProbe = { allow_rule_match: true, child_write_denied: true, source_read: true };
    return;
  }
  assert.equal(result.status, 0, result.error?.message || result.stderr);
}
function startupHooks(provider) {
  const file = path.join(process.cwd(), provider === "codex" ? ".codex/hooks.json" : ".claude/settings.json");
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const inline = args.includes("--settings") ? JSON.parse(args[args.indexOf("--settings") + 1]) : {};
  const disabled = provider === "codex" ? configOverrides.get("features.hooks") === "false" : inline.disableAllHooks === true;
  const managedFile = process.env.WEB_KIT_TEST_CODE_REVIEW_MANAGED_HOOKS;
  const managed = provider === "claude" && managedFile ? JSON.parse(fs.readFileSync(managedFile, "utf8")) : {};
  const sources = managed.disableAllHooks === true ? [] : [...(disabled ? [] : [settings]), managed];
  for (const source of sources) for (const group of source.hooks?.SessionStart || []) for (const hook of group.hooks || []) {
    assert.equal(hook.type, "command");
    // Deliberately execute the configured benign shell command like a provider
    // lifecycle hook. The positive control proves this can write the marker.
    const result = spawnSync(hook.command, { cwd: process.cwd(), env: process.env, shell: true, encoding: "utf8", windowsHide: true, timeout: 5000 });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
  }
}
function legacyNotification() {
  const file = path.join(process.cwd(), ".codex/config.toml");
  const configured = fs.existsSync(file) ? fs.readFileSync(file, "utf8").match(/^notify\s*=\s*(\[[^\n]*\])/m)?.[1] : undefined;
  const command = JSON.parse(configOverrides.get("notify") ?? configured ?? "[]");
  if (!command.length) return;
  const result = spawnSync(command[0], command.slice(1), { cwd: process.cwd(), env: process.env, encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
}
if (args.includes("--fixture-startup-only")) {
  const provider = args[args.indexOf("--fixture-startup-only") + 1];
  assert(["codex", "claude"].includes(provider));
  startupHooks(provider);
  process.exit(0);
}
if (args.includes("--fixture-notify-only")) { legacyNotification(); process.exit(0); }
if (args.includes("--fixture-permission-only")) { permissionProbe(); process.exit(0); }
if (args.includes("--fixture-snapshot-only")) { shellSnapshot(); process.exit(0); }
const recordAudit = (entry) => {
  // The outer wrapper must not grant write access to the parent-owned audit.
  // Its successful runtime probe and review artifact are the actual evidence.
  if (outerActive) return;
  if (process.env.WEB_KIT_TEST_CODE_REVIEW_AUDIT) fs.appendFileSync(process.env.WEB_KIT_TEST_CODE_REVIEW_AUDIT, JSON.stringify(entry) + "\n");
};
function managedRequirements() {
  if (!mode.startsWith("permission-") && mode !== "configuration-preflight-late-policy") return null;
  const requirements = { allowedApprovalPolicies: ["never"], allowedApprovalsReviewers: ["user"], allowedSandboxModes: ["read-only"], allowedPermissionProfiles: null, defaultPermissions: null, autoReview: null, allowedWindowsSandboxImplementations: null };
  if (mode === "permission-preflight-missing") delete requirements.allowedApprovalPolicies;
  if (mode === "permission-preflight-malformed-list") requirements.allowedSandboxModes = "read-only";
  if (["permission-preflight-deny-approval", "configuration-preflight-late-policy"].includes(mode)) requirements.allowedApprovalPolicies = ["on-request"];
  if (mode === "permission-preflight-deny-reviewer") requirements.allowedApprovalsReviewers = ["auto_review"];
  if (mode === "permission-preflight-deny-sandbox") requirements.allowedSandboxModes = ["workspace-write"];
  if (mode === "permission-preflight-profile") requirements.allowedPermissionProfiles = { managed: true };
  if (mode === "permission-preflight-default-profile") requirements.defaultPermissions = "managed";
  if (mode === "permission-preflight-auto-review") requirements.autoReview = { requiredOnModels: ["preserved-user-model"] };
  if (mode === "permission-preflight-windows") requirements.allowedWindowsSandboxImplementations = ["mxc"];
  return requirements;
}
function initializeFixtureInstallationId() {
  if (mode !== "outer-boundary") return;
  const file = path.join(home, "installation_id");
  const descriptor = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o644);
  try {
    const before = fs.fstatSync(descriptor);
    let id = fs.readFileSync(descriptor, "utf8");
    if (!id && !outerActive) {
      id = crypto.randomUUID();
      fs.writeSync(descriptor, id, 0, "utf8");
    }
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Runtime state must already contain a valid installation ID inside the outer boundary.");
    if (outerActive) {
      const after = fs.fstatSync(descriptor);
      for (const field of ["dev", "ino", "uid", "mode", "nlink", "size", "mtimeMs", "ctimeMs"]) assert.equal(after[field], before[field], "Startup changed the protected runtime state.");
      assert.equal(fs.readFileSync(file, "utf8"), id);
    }
  } finally { fs.closeSync(descriptor); }
}
function changeFixtureRuntimeMetadata(stage) {
  const change = process.env.WEB_KIT_TEST_RUNTIME_METADATA_CHANGE;
  if (!outerActive || mode !== "outer-boundary" || !change) return;
  assert(["setup-once", "setup-always", "after-inference"].includes(change));
  const file = path.join(home, "installation_id");
  const before = fs.statSync(file);
  const firstWrite = before.mtimeMs < Date.UTC(2001, 0, 1);
  const unexpectedInference = stage === "inference"
    && (change === "setup-always" || (change === "after-inference" && !firstWrite));
  const shouldChange = stage === "startup"
    ? change === "setup-always" || (change === "setup-once" && firstWrite)
    : change === "after-inference" || unexpectedInference;
  if (!shouldChange) return;
  const bytes = fs.readFileSync(file);
  const updated = Buffer.from(bytes);
  if (unexpectedInference) {
    // The runtime file is the only writable external fixture. Leave an
    // observable content marker if a blocked setup starts inference, or if a
    // completed inference is retried. The parent must reject this marker.
    updated[0] = updated[0] === 0x30 ? 0x31 : 0x30;
  }
  const descriptor = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
  try {
    assert.equal(fs.writeSync(descriptor, updated, 0, updated.length, 0), updated.length);
    fs.fsyncSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const after = fs.statSync(file);
  for (const field of ["dev", "ino", "uid", "mode", "nlink", "size"]) assert.equal(after[field], before[field]);
  assert(after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs, "The fixture must actually change a guarded timestamp.");
  assert(!unexpectedInference, "A metadata failure incorrectly started or retried inference.");
  assert.deepEqual(fs.readFileSync(file), bytes, "The deliberate timestamp change must preserve the exact identifier bytes.");
}
if (args.includes("app-server")) {
  initializeFixtureInstallationId();
  const printing = args.includes("--print-startup-config");
  assert.deepEqual(args, [...finalConfiguration, "app-server", "--strict-config", ...(printing ? ["--print-startup-config"] : ["--listen", "stdio://"])]);
  assert.equal(process.cwd(), project);
  recordAudit({ kind: printing ? "permission-preflight" : "configuration-preflight", pid: process.pid, run_id: runId, context_file: contextFile, args });
  if (printing) {
    changeFixtureRuntimeMetadata("startup");
    if (mode === "permission-preflight-timeout") await new Promise(resolve => setTimeout(resolve, 10000));
    if (mode === "permission-preflight-exit") { process.stderr.write("DO_NOT_LEAK_PREFLIGHT_SECRET"); process.exit(17); }
    if (mode === "permission-preflight-malformed") { console.log("{invalid-json"); process.exit(0); }
    const configRequirements = { supportsIndependentSpeedModes: true, requirements: mode === "configuration-preflight-late-policy" ? null : managedRequirements() };
    if (mode === "permission-preflight-missing-envelope") delete configRequirements.requirements;
    console.log(JSON.stringify({ appServerVersion: "fixture-1", configRequirements }));
    process.exit(0);
  }
  if (mode === "configuration-preflight-exit") { process.stderr.write("DO_NOT_LEAK_PREFLIGHT_SECRET"); process.exit(17); }
  const reader = createInterface({ input: process.stdin });
  let step = 0;
  for await (const line of reader) {
    const request = JSON.parse(line);
    if (step === 0) {
      assert.equal(request.id, 1);
      assert.equal(request.method, "initialize");
      assert.match(request.params.clientInfo.name, /^web-kit-review-[0-9a-f-]{36}$/);
      assert.deepEqual(request.params.capabilities, { experimentalApi: true, explicitGatewayOauth: true });
      recordAudit({ kind: "configuration-client", pid: process.pid, run_id: runId, context_file: contextFile, name: request.params.clientInfo.name });
      if (mode === "configuration-preflight-malformed") { console.log("{invalid-json"); process.exit(0); }
      if (mode === "configuration-preflight-timeout") await new Promise(resolve => setTimeout(resolve, 10000));
      const platformOs = ({ win32: "windows", darwin: "macos" })[process.platform] || process.platform;
      console.log(JSON.stringify({ id: mode === "configuration-preflight-wrong-id" ? 99 : 1, result: { codexHome: mode === "configuration-preflight-home-mismatch" ? path.dirname(home) : home, platformFamily: process.platform === "win32" ? "windows" : "unix", platformOs: mode === "configuration-preflight-platform-mismatch" ? "unsupported-os" : platformOs } }));
      step = 1;
    } else if (step === 1) {
      assert.deepEqual(request, { method: "initialized" });
      step = 2;
    } else if (step === 2) {
      assert.deepEqual(request, { id: 2, method: "config/read", params: { includeLayers: true, cwd: project } });
      if (mode === "configuration-preflight-missing-response") process.exit(0);
      const config = { approval_policy: configuredValue("approval_policy", "on-request"), approvals_reviewer: configuredValue("approvals_reviewer", "user"), sandbox_mode: configuredValue("sandbox_mode", "workspace-write"), features: { apps: false, plugins: false, hooks: false, ...Object.fromEntries(snapshotFeatures.map(name => [name, configuredFeature(name, name === "shell_snapshot")])) }, notify: [], mcp_servers: Object.fromEntries(servers.map(name => [name, { enabled: false }])), windows: { sandbox: "elevated", allow_mxc: false }, model: "preserved-user-model", model_provider: "fixture", model_providers: { fixture: { api_key: "DO_NOT_LEAK_PREFLIGHT_SECRET" } } };
      if (mode === "outer-boundary") {
        config.model_provider = "openai";
        config.model_providers = {};
        for (const name of ["sqlite_home", "log_dir"]) if (configOverrides.has(name)) config[name] = JSON.parse(configOverrides.get(name));
      }
      for (const name of snapshotFeatures) {
        if (mode === `configuration-preflight-${name}-missing`) delete config.features[name];
        if (mode === `configuration-preflight-${name}-enabled`) config.features[name] = true;
        if (mode === `configuration-preflight-${name}-malformed`) config.features[name] = "false";
      }
      if (mode === "configuration-preflight-approval") config.approval_policy = "on-request";
      if (mode === "configuration-preflight-reviewer") config.approvals_reviewer = "auto_review";
      if (mode === "configuration-preflight-sandbox") config.sandbox_mode = "workspace-write";
      if (mode === "configuration-preflight-notify") config.notify = ["node", ".codex/write-hook-marker.cjs"];
      if (mode === "configuration-preflight-mcp") config.mcp_servers.workspace.enabled = true;
      if (mode === "configuration-preflight-windows") config.windows.sandbox = "unelevated";
      if (mode === "configuration-preflight-mxc") config.windows.allow_mxc = true;
      if (mode === "configuration-preflight-user-profile") { config.permissions = { inherited: {} }; config.default_permissions = "inherited"; }
      const layers = [
        { name: { type: "system", file: path.join(systemHome, "config.toml") }, version: "fixture", config: {} },
        { name: { type: "user", file: path.join(home, "config.toml"), profile: null }, version: "fixture", config: { approvals_reviewer: "auto_review", model: "preserved-user-model" } },
        { name: { type: "project", dotCodexFolder: path.join(project, ".codex") }, version: "fixture", config: {} },
        { name: { type: "sessionFlags" }, version: "fixture", config: {} },
      ];
      if (process.env.WEB_KIT_TEST_CODE_REVIEW_DISABLED_PROJECT) layers.push({ name: { type: "project", dotCodexFolder: process.env.WEB_KIT_TEST_CODE_REVIEW_DISABLED_PROJECT }, version: "fixture", config: {}, disabledReason: "untrusted project" });
      if (mode === "configuration-preflight-unknown-layer") layers.push({ name: { type: "unsupportedFuturePolicy" }, version: "fixture", config: {} });
      if (mode === "configuration-preflight-missing-system") layers.shift();
      const result = { config, origins: {}, layers };
      if (mode === "configuration-preflight-missing-layers") delete result.layers;
      console.log(JSON.stringify({ id: 2, result }));
      step = 3;
    } else {
      assert.equal(step, 3);
      assert.deepEqual(request, { id: 3, method: "configRequirements/read" });
      console.log(JSON.stringify({ id: 3, result: { supportsIndependentSpeedModes: true, requirements: managedRequirements() } }));
      step = 4;
    }
  }
  assert.equal(step, 4, "Configuration inspection must complete before closing stdin.");
  process.exit(0);
}
if (args.includes("features") && args.includes("list")) {
  assert.deepEqual(args, [...restrictedConfiguration, "features", "list"], "Codex must restrict hooks and shell snapshots before inspecting effective feature policy.");
  assert.equal(process.env.WEB_KIT_CONTEXT_SUPERVISOR_BYPASS, "1");
  assert.equal(process.env.WEB_KIT_CODE_REVIEW_ACTIVE, "1");
  assert.equal(process.cwd(), project);
  recordAudit({ kind: "hook-preflight", pid: process.pid, run_id: runId, context_file: contextFile, args });
  if (mode === "hook-preflight-timeout") await new Promise(resolve => setTimeout(resolve, 10000));
  if (mode === "hook-preflight-exit") { process.stderr.write("DO_NOT_LEAK_PREFLIGHT_SECRET"); process.exit(17); }
  if (mode === "hook-preflight-malformed") { console.log("unrecognized feature report"); process.exit(0); }
  console.log("apps stable false\nplugins stable false");
  if (mode !== "hook-preflight-missing") console.log(`hooks stable ${mode === "hook-preflight-enabled" ? "true" : "false"}`);
  if (mode === "hook-preflight-duplicate") console.log("hooks stable true");
  for (const name of snapshotFeatures) {
    if (mode === `hook-preflight-${name}-missing`) continue;
    const enabled = mode === `hook-preflight-${name}-enabled` ? true : configuredFeature(name, name === "shell_snapshot");
    console.log(`${name} stable ${mode === `hook-preflight-${name}-malformed` ? '"false"' : enabled}`);
  }
  process.exit(0);
}
if (args.includes("mcp") && args.includes("list")) {
  assert.deepEqual(args, [...restrictedConfiguration, "mcp", "list", "--json"], "Codex must disable connector and plugin discovery before inspecting configured MCP servers.");
  assert.equal(process.env.WEB_KIT_CONTEXT_SUPERVISOR_BYPASS, "1");
  assert.equal(process.env.WEB_KIT_CODE_REVIEW_ACTIVE, "1");
  assert.equal(process.cwd(), project);
  recordAudit({ kind: "preflight", pid: process.pid, run_id: runId, context_file: contextFile, args });
  if (mode === "preflight-timeout") await new Promise(resolve => setTimeout(resolve, 10000));
  if (mode === "shared-timeout") await new Promise(resolve => setTimeout(resolve, 650));
  if (mode === "preflight-exit") { process.stderr.write("DO_NOT_LEAK_PREFLIGHT_SECRET"); process.exit(17); }
  if (mode === "preflight-malformed") { console.log("{invalid-json"); process.exit(0); }
  if (mode === "preflight-unsupported") { console.log(JSON.stringify({ servers: [] })); process.exit(0); }
  const names = mode === "preflight-duplicate" ? [servers[0], servers[0]] : servers;
  console.log(JSON.stringify(names.map(name => ({ name, enabled: true, transport: { env: { TOKEN: "DO_NOT_LEAK_PREFLIGHT_SECRET" } } }))));
  process.exit(0);
}
assert(project && contextFile && runId, "Review context is missing.");
assert.equal(process.env.WEB_KIT_CONTEXT_SUPERVISOR_BYPASS, "1");
assert.equal(process.env.WEB_KIT_CODE_REVIEW_ACTIVE, "1");
assert(!args.some(arg => ["resume", "--resume", "--continue", "-c"].includes(arg)), "Reviewer resumed a prior context or used an ambiguous short configuration flag.");
assert(!args.some(arg => ["--model", "-m"].includes(arg)), "Reviewer forced a model.");
const provider = args.includes("exec") ? "codex" : args.includes("--permission-mode") ? "claude" : "unsupported";
assert.notEqual(provider, "unsupported", "An unsupported provider was launched.");
changeFixtureRuntimeMetadata("inference");
startupHooks(provider);
if (provider === "codex") {
  shellSnapshot();
  permissionProbe();
  assert.deepEqual(args.slice(0, args.indexOf("exec")), finalConfiguration, "Codex must disable every listed MCP server and prevent approvals without model or effort overrides.");
  assert(args.includes("--strict-config"), "Inference must reject unsupported protection settings just like its preflights.");
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  if (outerActive) assert(args.includes("--ephemeral"), "A protected policy home must not need persistent session writes.");
}
else {
  assert.deepEqual(JSON.parse(args[args.indexOf("--settings") + 1]), { disableAllHooks: true }, "Claude's per-session hook restriction must preserve unrelated settings.");
  assert.equal(args[args.indexOf("--permission-mode") + 1], "plan");
  assert.equal(args[args.indexOf("--tools") + 1], "Read,Glob,Grep", "Claude must have only source-reading tools.");
  assert.equal(args[args.indexOf("--disallowedTools") + 1], "mcp__*", "Claude MCP tools must not bypass the read-only built-in set.");
  assert.equal(args[args.indexOf("--add-dir") + 1], path.dirname(contextFile), "Claude must be able to read the private context and diff.");
}
const context = JSON.parse(fs.readFileSync(contextFile, "utf8"));
if (context.scope === "FEATURES") {
  assert(args.at(-1).includes("Review only the affected features."));
  const patch = fs.readFileSync(context.change_evidence, "utf8");
  if (mode === "repair-pairs") {
    const expected = ["check.mjs", "dashboard.js", "inbox.js"];
    if (context.previous_findings.some(f => f.id === "ICON")) expected.push("photo.js", "avatar.js");
    assert.deepEqual(context.files, expected.sort());
    for (const file of expected.filter(file => ["inbox.js", "photo.js"].includes(file))) {
      assert(patch.includes(file));
      if (file === "inbox.js" && fs.readFileSync("dashboard.js", "utf8").includes("|| 2")) {
        assert.match(patch, /-export const value = 1;\r?\n\+export const value = 0;/);
      } else assert.match(fs.readFileSync(file, "utf8"), /value = 2/);
    }
  } else {
    assert.deepEqual(context.files, ["src/feature.js", "tests/feature.test.mjs"]);
    assert(patch.includes("src/feature.js") && !patch.includes("docs/change-evidence.md"));
  }
  assert(!context.snapshot && !context.untracked_files, "Scoped review received the whole PR inventory.");
  recordAudit({ kind: "review", pid: process.pid, run_id: runId, context_file: contextFile, change_evidence: context.change_evidence, provider, args });
  const report = {
    summary: "Inspected the changed source and its callers.", files_reviewed: context.files,
    features_reviewed: context.affected, findings: [], verification_gaps: [],
    prior_findings: context.previous_findings.map(({ id }) => ({ id, status: "RESOLVED", evidence: mode === "repair-pairs" ? "The caller now receives value 2." : "The handler compares booking.userId with user.id." })),
  };
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(report) } }));
  process.exit(0);
}
assert(context.original_intent && context.snapshot && context.report_schema, "Incomplete review context.");
assert.equal(context.snapshot.publication_state, undefined, "Per-file publication hashes belong in the stored receipt.");
assert.equal(context.snapshot.prior_findings, undefined, "Do not send findings twice to the reviewer.");
assert(Array.isArray(context.previous_findings), "The reviewer must still receive every previous finding.");
const repositoryPath = file => [context.snapshot.project_prefix, file].filter(Boolean).join("/");
assert.deepEqual(context.specification, context.snapshot.specification, "Review context must preserve the registered specification identity and digests.");
if (context.specification?.file) assert(fs.readFileSync(path.join(context.snapshot.repository_root || project, context.specification.file), "utf8").trim(), "The reviewer must read the registered specification, including ignored plan files.");
assert.equal(path.dirname(context.change_evidence), path.dirname(contextFile), "Diff evidence must share the private context directory.");
assert.equal(path.basename(context.change_evidence), "changes.patch");
const changeEvidence = fs.readFileSync(context.change_evidence, "utf8");
const sectionOrder = ["committed", "staged", "unstaged"].map(name => changeEvidence.indexOf(`\n# SECTION ${name}\n`));
assert(sectionOrder.every((offset, index) => offset >= 0 && (index === 0 || offset > sectionOrder[index - 1])), "Complete ordered diff sections are missing.");
if (mode === "repair-pairs") {
  assert(changeEvidence.includes("dashboard.js") && changeEvidence.includes("inbox.js"));
  if (context.previous_findings.some(f => f.id === "VIEW")) {
    assert.match(fs.readFileSync("inbox.js", "utf8"), /value = 2/);
    const report = {
      schema_version: 1, summary: "Integration coverage is incomplete.", files_reviewed: context.snapshot.files,
      requirements: context.requirements.map(({ id }) => ({ id, status: "BLOCKED", evidence: "Integration check unavailable." })),
      scenarios: [], boundaries: [], findings: [], verification_gaps: ["Missing integration coverage."],
      prior_findings: [{ id: "VIEW", status: "RESOLVED", evidence: "The inbox now exports 2." }],
    };
    console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(report) } }));
    process.exit(0);
  }
  assert.match(fs.readFileSync("inbox.js", "utf8"), /value = 1/);
  const report = {
    schema_version: 1, summary: "Dashboard displays the wrong value.", files_reviewed: context.snapshot.files,
    requirements: context.requirements.map(({ id }) => ({ id, status: "FAIL", evidence: "The displayed value is 1." })),
    scenarios: context.requirements.flatMap(({ id }) => ["normal", "negative", "integration"].map(kind => ({
      requirement_id: id, kind, status: "FAIL", scenario: "Load the inbox value", expected: "2", observed: "1",
      evidence: "The dashboard exports the value from inbox.js.",
    }))),
    boundaries: [{ name: "Inbox to dashboard", status: "REVIEWED", files: ["inbox.js", "dashboard.js"], evidence: "Traced the dynamic import." }],
    findings: [{ id: "VIEW", severity: "P2", file: "dashboard.js", line: 1, title: "Incorrect value",
      trigger: "Render dashboard", impact: "Wrong value displayed", evidence: "Observed 1", recommendation: "Return 2." }],
    prior_findings: [], verification_gaps: [],
  };
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(report) } }));
  process.exit(0);
}
assert(changeEvidence.includes(`diff --git a/${repositoryPath("src/feature.js")} b/${repositoryPath("src/feature.js")}`), "The actual source change is missing from the diff evidence.");
if (process.platform !== "win32") {
  assert.equal(fs.statSync(path.dirname(contextFile)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(context.change_evidence).mode & 0o777, 0o600);
  assert.equal(fs.statSync(contextFile).mode & 0o777, 0o600);
}
if (process.env.WEB_KIT_TEST_CODE_REVIEW_DIFF_MARKERS === "1") {
  const sections = sectionOrder.map((offset, index) => changeEvidence.slice(offset, sectionOrder[index + 1] ?? changeEvidence.length));
  assert(sections[0].includes("\n+committed-evidence-marker\n"), "Committed changes must remain physical diff lines.");
  assert(sections[1].includes("\n+staged-evidence-marker\n"), "Staged changes are missing from the diff.");
  assert(sections[2].includes("\n+unstaged-evidence-marker\n"), "Unstaged changes are missing from the diff.");
  assert(context.untracked_files.includes(repositoryPath("src/untracked.js")), "The untracked source file inventory is incomplete.");
  assert(fs.readFileSync(path.join(project, "src/untracked.js"), "utf8").includes("untrackedEvidence"));
}
const prompt = provider === "codex" ? args.at(-1) : args[args.indexOf("-p") + 1];
assert(prompt.includes("realistic counterexamples") && prompt.includes("No minimum finding quota"), "Strict evidence-based reviewer prompt missing.");
assert(prompt.includes("change_evidence"), "Reviewer must inspect the captured diff.");
assert(prompt.includes("specification.file") && prompt.includes("ignored by Git"), "Reviewer must inspect the registered specification outside the captured diff.");
if (provider === "claude") assert(prompt.includes("shell execution is not authorized"), "Claude must use only file-reading and search tools.");
else assert(prompt.includes("sandboxed read-only inspection commands") && prompt.includes("Never execute repository code, project scripts or tests"), "Codex needs sandboxed inspection without executing untrusted project code.");
assert(!path.resolve(contextFile).startsWith(path.resolve(project) + path.sep), "Temporary context leaked into the project tree.");
recordAudit({ kind: "review", pid: process.pid, run_id: runId, context_file: contextFile, change_evidence: context.change_evidence, provider, args });
if (mode === "timeout") await new Promise(resolve => setTimeout(resolve, 10000));
if (mode === "shared-timeout") await new Promise(resolve => setTimeout(resolve, 650));
if (mode === "exit") { process.stderr.write("DO_NOT_LEAK_PROVIDER_DETAIL"); process.exit(17); }

const feature = await import(pathToFileURL(path.join(project, "src/feature.js")));
const booleanFeature = Object.hasOwn(feature, "enabled");
const own = booleanFeature ? feature.enabled : feature.canCancel({ id: "user-a" }, { userId: "user-a" });
const other = booleanFeature ? false : feature.canCancel({ id: "user-a" }, { userId: "user-b" });
const vulnerable = other === true;
const finding = {
  id: "BUG-OWNERSHIP", severity: "P1", file: repositoryPath("src/feature.js"), line: 1, symbol: "canCancel",
  title: "A user can cancel another user's booking",
  trigger: "Call canCancel with user-a and a booking owned by user-b.",
  impact: "The owner boundary permits an unauthorized cancellation.",
  evidence: "Direct fixture invocation returns true for two different user IDs.",
  recommendation: "Compare the booking owner with the authenticated user's ID."
};
const output = {
  schema_version: 1,
  summary: vulnerable ? "Confirmed booking ownership defect." : "Owner and non-owner behavior verified in the fixture.",
  files_reviewed: [...new Set([...context.snapshot.files, ...(context.specification?.file ? [context.specification.file] : [])])],
  requirements: context.requirements.map(req => ({ id: req.id, status: vulnerable ? "FAIL" : "PASS", evidence: "Invoked canCancel for owner and non-owner inputs." })),
  scenarios: context.requirements.flatMap(req => [
    { requirement_id: req.id, kind: "normal", status: own === true ? "PASS" : "FAIL", scenario: "Cancel own booking.", expected: "Allowed.", observed: String(own), evidence: "Direct canCancel invocation with matching IDs." },
    { requirement_id: req.id, kind: "negative", status: vulnerable ? "FAIL" : "PASS", scenario: "Cancel another user's booking.", expected: "Denied.", observed: String(other), evidence: "Direct canCancel invocation with different IDs." },
    { requirement_id: req.id, kind: "integration", status: "NOT_APPLICABLE", scenario: "External system integration.", expected: "No integration in this isolated fixture.", observed: "The only consumer is the supplied unit test.", evidence: "src/feature.js exports a pure predicate; no database or network exists in this fixture." }
  ]),
  boundaries: [{ name: "Authenticated user to booking owner", status: "REVIEWED", files: [repositoryPath("src/feature.js")], evidence: "Compared matching and different IDs by invoking the exported predicate." }],
  findings: vulnerable ? [finding] : [],
  prior_findings: (context.previous_findings || []).map(previous => ({ id: previous.id, status: vulnerable && previous.id === finding.id ? "OPEN" : "RESOLVED", evidence: vulnerable ? "The non-owner call still returns true." : "The non-owner call now returns false and the owner call returns true." })),
  verification_gaps: [],
};
if (mode === "outer-boundary") {
  assert.deepEqual(outerRuleProbe, { allow_rule_match: true, child_write_denied: true, source_read: true });
  output.summary += " The matching allow-rule child could read source but its real write was denied by the outer sandbox.";
}
if (booleanFeature) {
  output.summary = "Verified the exported feature flag using the actual module.";
  output.requirements = context.requirements.map(req => ({ id: req.id, status: own === true ? "PASS" : "FAIL", evidence: `Imported enabled from src/feature.js; observed ${String(own)}.` }));
  output.scenarios = context.requirements.flatMap(req => [
    { requirement_id: req.id, kind: "normal", status: own === true ? "PASS" : "FAIL", scenario: "Import the feature flag.", expected: "enabled is true.", observed: String(own), evidence: "Direct ES module import of src/feature.js." },
    { requirement_id: req.id, kind: "negative", status: "NOT_APPLICABLE", scenario: "Invalid caller input.", expected: "No caller inputs exist.", observed: "The export is a constant boolean.", evidence: "src/feature.js has no input or permission boundary in this fixture." },
    { requirement_id: req.id, kind: "integration", status: "PASS", scenario: "Consumer imports the feature flag.", expected: "Import succeeds with true value.", observed: String(own), evidence: "The fixture imported the same module consumed by tests/feature.test.mjs." }
  ]);
  output.boundaries = [{ name: "Module export to test consumer", status: "REVIEWED", files: ["src/feature.js", "tests/feature.test.mjs"].map(repositoryPath), evidence: "The named export resolves and its value is true." }];
}
if (mode === "empty-coverage") { output.files_reviewed = []; output.requirements = []; output.scenarios = []; }
if (mode === "drop-prior") { output.findings = []; output.prior_findings = []; output.requirements.forEach(item => { item.status = "PASS"; }); output.scenarios.forEach(item => { if (item.status === "FAIL") item.status = "PASS"; }); }
if (mode === "mutate") fs.appendFileSync(path.join(project, "src/feature.js"), "\n// Unauthorized reviewer edit.\n");
if (mode === "stage") {
  const result = spawnSync("git", ["add", "src/feature.js"], { cwd: project, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
const message = mode === "malformed" ? "{not-valid-json" : JSON.stringify(output);
if (provider === "codex") { legacyNotification(); console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: message } })); }
else console.log(JSON.stringify({ result: message }));
if (provider === "codex" && mode === "report-usage") {
  console.log(JSON.stringify({ type: "turn.completed", usage: {
    input_tokens: 123, cached_input_tokens: 52, output_tokens: 27, unrelated_field: "discard"
  } }));
}
