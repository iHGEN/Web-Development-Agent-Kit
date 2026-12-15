#!/usr/bin/env node
// Optional, project-local Spec Kit planning. Web Kit owns execution and review.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const SPEC_KIT_VERSION = "1.5.0";
export const SPEC_KIT_COMMIT = "5e688358d1b016b4ea9ff0c06d463e0a526bdecf";
export const SPEC_KIT_SOURCE = `git+https://github.com/github/spec-kit.git@${SPEC_KIT_COMMIT}`;
export const SPEC_KIT_STATE = ".agent-core/state/speckit.json";
export const PRESET_MARKER = "<!-- WEB-KIT:SPEC-KIT:PRESET:1 -->";
const PRESET_ID = "web-kit";
const PRESET_VERSION = "1.0.0";
const OWNERSHIP_FORMAT = "text-lf-git-mode-v1";
const COMMANDS = ["constitution", "specify", "clarify", "plan", "tasks", "analyze", "checklist", "implement", "converge"];
const INTEGRATIONS = new Set(["codex", "claude"]);
const SEEDS = [".specify/memory/constitution.md", ".specify/memory/.constitution-template.json"];
const LOCAL_SCOPE = ".agent-core/instructions/.local-scope.json";
const LEGACY_SETUP_LOCK = ".agent-core/.speckit-setup.lock";
const TEMPORARY_PROBE = "00000000-0000-0000-0000-000000000000";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRESET_DIRECTORY = path.resolve(HERE, "../integrations/spec-kit/preset");
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const gitEnvironmentKeys = /^(?:GIT_DIR|GIT_COMMON_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_NAMESPACE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_CONFIG|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+)$/;

const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const json = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const posix = filename => filename.split(path.sep).join("/");
const inside = (root, filename) => {
  const relative = path.relative(root, filename);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
};

function projectRoot(project) {
  const root = fs.realpathSync(path.resolve(project));
  if (!fs.statSync(root).isDirectory()) throw new Error("The project must be an existing directory.");
  return root;
}

function canonicalRelative(relative) {
  if (typeof relative !== "string" || !relative || relative.length > 1000 || /[\\\x00-\x1f\x7f:]/.test(relative)
    || path.posix.isAbsolute(relative) || relative.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
    throw new Error("Unsafe Spec Kit artifact path.");
  }
  return relative;
}

// A user-selected root alias is resolved once; no links below that root are followed.
function safePath(root, relative, leaf = "file") {
  canonicalRelative(relative);
  let current = root;
  const parts = relative.split("/");
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    let info;
    try { info = fs.lstatSync(current); }
    catch (error) { if (error.code === "ENOENT") continue; throw error; }
    if (info.isSymbolicLink()) throw new Error(`Refusing linked Spec Kit path: ${relative}`);
    const directory = i < parts.length - 1 || leaf === "directory";
    if (directory ? !info.isDirectory() : !info.isFile()) throw new Error(`Unexpected file type at ${relative}`);
  }
  return current;
}

function snapshot(root, relative) {
  const filename = safePath(root, relative);
  let before;
  try { before = fs.lstatSync(filename); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (before.size > MAX_FILE_BYTES) throw new Error(`Spec Kit artifact is too large: ${relative}`);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error(`Artifact changed while opening ${relative}`);
    const content = fs.readFileSync(fd);
    const after = fs.fstatSync(fd);
    if (content.length > MAX_FILE_BYTES || opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) {
      throw new Error(`Artifact changed while reading ${relative}`);
    }
    return { content, sha256: hash(content), mode: after.mode & 0o777 };
  } finally { fs.closeSync(fd); }
}

// Git checkouts may change text line endings and non-executable permission
// bits. Normalize only these persistent ownership properties, never snapshots
// used to detect concurrent writes or to restore exact bytes during rollback.
function textWithLfEndings(content) {
  if (content.includes(0)) return null;
  const text = content.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(content)) return null;
  return text.replace(/\r\n/g, "\n");
}

const gitMode = mode => mode & 0o100 ? 0o755 : 0o644;
function ownedFingerprint(value, previous) {
  const text = textWithLfEndings(value.content);
  // Refreshing on Windows must not discard executable intent already recorded
  // on POSIX; Git can retain that index bit even though stat cannot expose it.
  const mode = process.platform === "win32" && previous ? previous.mode : value.mode;
  return { sha256: text === null ? value.sha256 : hash(text), mode: gitMode(mode) };
}

function ownedMatches(current, expected, format) {
  if (!current || !expected) return current === expected;
  // Windows stat/chmod cannot reliably express Git's executable bit. On POSIX,
  // retain owner-execute intent while ignoring umask/read/write permission drift.
  if (process.platform !== "win32" && gitMode(current.mode) !== gitMode(expected.mode)) return false;
  if (current.sha256 === expected.sha256) return true;
  const text = textWithLfEndings(current.content);
  if (text === null) return false;
  if (hash(text) === expected.sha256) return true;
  // Earlier schema-1 states stored raw bytes. Accept an old CRLF fingerprint
  // only if reconstructing those exact line endings proves the same content;
  // never replace an unknown fingerprint with the current file's content.
  return format === undefined && hash(text.replace(/\n/g, "\r\n")) === expected.sha256;
}

function parseJson(bytes, label) {
  try {
    const result = JSON.parse(bytes.toString("utf8"));
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error();
    return result;
  } catch { throw new Error(`Invalid JSON object in ${label}.`); }
}

function readObject(root, relative, required = false) {
  const found = snapshot(root, relative);
  if (!found) {
    if (required) throw new Error(`Missing ${relative}.`);
    return null;
  }
  return parseJson(found.content, relative);
}

function skillPath(integration, command) {
  return `${integration === "codex" ? ".agents" : ".claude"}/skills/speckit-${command}/SKILL.md`;
}

function managedPath(relative, integration) {
  canonicalRelative(relative);
  return [".specify/init-options.json", ".specify/integration.json", ".specify/.gitignore", ".specify/presets/.registry",
    ".specify/integrations/speckit.manifest.json", `.specify/integrations/${integration}.manifest.json`].includes(relative)
    || /^\.specify\/scripts\/(?:bash\/[a-zA-Z0-9_.-]+\.(?:sh|py)|python\/[a-zA-Z0-9_.-]+\.py|powershell\/[a-zA-Z0-9_.-]+\.ps1)$/.test(relative)
    || /^\.specify\/templates\/[a-zA-Z0-9_.-]+\.md$/.test(relative)
    || relative.startsWith(".specify/presets/web-kit/")
    || COMMANDS.some(command => relative === skillPath(integration, command));
}

function readState(root) {
  const state = readObject(root, SPEC_KIT_STATE);
  if (!state) return null;
  if (state.schema_version !== 1 || typeof state.enabled !== "boolean" || !INTEGRATIONS.has(state.integration)
    || !["shared", "local"].includes(state.instruction_scope) || typeof state.spec_kit_version !== "string"
    || !/^[a-f0-9]{40}$/.test(state.spec_kit_commit || "") || !SHA256.test(state.preset_sha256 || "")
    || !state.files || typeof state.files !== "object" || Array.isArray(state.files)
    || Object.keys(state.files).length > MAX_FILES || !Array.isArray(state.seeded_files)
    || state.seeded_files.some(relative => !SEEDS.includes(relative))
    || state.ownership_format !== undefined && state.ownership_format !== OWNERSHIP_FORMAT) throw new Error("Invalid Spec Kit ownership state.");
  for (const [relative, entry] of Object.entries(state.files)) {
    if (!managedPath(relative, state.integration) || !entry || !SHA256.test(entry.sha256 || "")
      || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777
      || state.ownership_format === OWNERSHIP_FORMAT && ![0o644, 0o755].includes(entry.mode)) throw new Error("Invalid Spec Kit owned file entry.");
  }
  for (const command of COMMANDS) {
    if (!Object.hasOwn(state.files, skillPath(state.integration, command))) throw new Error(`Spec Kit ownership is incomplete for ${command}.`);
  }
  if (!Object.hasOwn(state.files, ".specify/integration.json") || !Object.hasOwn(state.files, ".specify/presets/.registry")) {
    throw new Error("Spec Kit ownership is missing required configuration.");
  }
  return state;
}

function instructionScope(root) {
  const scope = readObject(root, LOCAL_SCOPE);
  if (!scope) return "shared";
  if (scope.schema_version !== 1 || scope.instruction_scope !== "local") throw new Error("Invalid local instruction scope. Run Web Kit doctor before Spec Kit setup.");
  return "local";
}

function filesBelow(root) {
  const entries = new Map();
  let total = 0;
  function walk(directory, prefix = "") {
    for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      canonicalRelative(relative);
      if (item.isSymbolicLink()) throw new Error(`Linked generated artifact: ${relative}`);
      if (item.isDirectory()) { walk(safePath(root, relative, "directory"), relative); continue; }
      if (!item.isFile()) throw new Error(`Non-file generated artifact: ${relative}`);
      const value = snapshot(root, relative);
      total += value.content.length;
      if (entries.size >= MAX_FILES || total > MAX_TOTAL_BYTES) throw new Error("Generated Spec Kit artifacts exceed the bounded installation size.");
      entries.set(relative, value);
    }
  }
  walk(root);
  return entries;
}

function presetFiles(directory) {
  const root = fs.realpathSync(directory);
  const entries = filesBelow(root);
  if (!entries.has("preset.yml") || !entries.has("templates/constitution-template.md")) throw new Error("The bundled Web Kit Spec Kit preset is incomplete. Update Web Kit first.");
  const digest = fingerprint => hash([...entries].map(([name, value]) => `${name}\0${fingerprint(value)}\0`).join(""));
  return { root, entries, sha256: digest(value => ownedFingerprint(value).sha256),
    legacy_sha256: [digest(value => value.sha256), digest(value => {
      const text = textWithLfEndings(value.content);
      return text === null ? value.sha256 : hash(text.replace(/\n/g, "\r\n"));
    })] };
}

function presetMatches(preset, state) {
  return preset.sha256 === state.preset_sha256
    || state.ownership_format === undefined && preset.legacy_sha256.includes(state.preset_sha256);
}

function childEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:SPECKIT|SPECIFY)_/.test(key) || gitEnvironmentKeys.test(key)
      || ["PYTHONHOME", "PYTHONPATH", "PYTHONSTARTUP", "VIRTUAL_ENV"].includes(key)) delete env[key];
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", UV_NO_PROGRESS: "1", NO_COLOR: "1", PYTHONNOUSERSITE: "1" };
}

function trustedExecutable(program, root) {
  const names = process.platform === "win32" ? [`${program}.exe`, program] : [program];
  for (const directory of String(process.env.PATH || "").split(path.delimiter).filter(value => value && path.isAbsolute(value))) {
    for (const name of names) {
      try {
        const lexical = path.resolve(directory, name);
        const filename = fs.realpathSync(lexical);
        if (inside(root, lexical) || inside(root, filename) || !fs.statSync(filename).isFile()) continue;
        if (process.platform !== "win32") fs.accessSync(filename, fs.constants.X_OK);
        return filename;
      } catch {}
    }
  }
  return null;
}

function temporaryRoot(project) {
  const directory = fs.realpathSync(os.tmpdir());
  let checkout = project;
  const git = trustedExecutable("git", project);
  if (git) {
    try { checkout = fs.realpathSync(run(git, ["-c", "core.fsmonitor=false", "rev-parse", "--show-toplevel"], project).stdout.trim()); }
    catch { /* A project without Git still must keep staging outside its root. */ }
  }
  if (inside(checkout, directory)) throw new Error("The temporary directory is inside the working tree. Select an external temporary directory before Spec Kit setup.");
  return directory;
}

function run(executable, args, cwd, options = {}) {
  const result = spawnSync(executable, args, { cwd, encoding: "utf8", env: childEnvironment(), windowsHide: true,
    shell: false, timeout: 180000, maxBuffer: 8 * 1024 * 1024, ...options });
  if (result.error) throw new Error(`Spec Kit command failed: ${result.error.message}`);
  if (result.signal || result.status !== 0) {
    throw new Error(`Spec Kit command failed (${result.signal || `exit ${result.status}`}): ${String(result.stderr || result.stdout || "").trim().slice(-4000)}`);
  }
  return result;
}

export function generateSpecKit(stage, { integration, presetDirectory, project }) {
  const uv = trustedExecutable("uv", project);
  if (!uv) throw new Error("Optional Spec Kit setup requires uv on PATH outside the project. Install uv, then retry; ordinary Web Kit commands remain available.");
  run(uv, ["--no-config", "tool", "run", "--from", SPEC_KIT_SOURCE, "specify", "init", "--here", "--integration", integration,
    "--script", "py", "--non-interactive", "--ignore-agent-tools", "--integration-options=--events false", "--preset", presetDirectory], stage);
}

function validateGenerated(stage, integration, preset) {
  const entries = filesBelow(stage);
  const read = relative => {
    const item = entries.get(relative);
    if (!item) throw new Error(`Spec Kit did not generate ${relative}.`);
    return item.content;
  };
  const settings = parseJson(read(".specify/integration.json"), "generated integration.json");
  const setup = settings.integration_settings?.[integration];
  if (settings.version !== SPEC_KIT_VERSION || settings.integration !== integration || settings.default_integration !== integration
    || JSON.stringify(settings.installed_integrations) !== JSON.stringify([integration])
    || setup?.script !== "py" || setup?.raw_options !== "--events false"
    || ![false, "false"].includes(setup?.parsed_options?.events)) throw new Error("Generated Spec Kit version or integration options do not match the pinned planning configuration.");
  const registry = parseJson(read(".specify/presets/.registry"), "generated preset registry");
  if (registry.presets?.[PRESET_ID]?.version !== PRESET_VERSION || registry.presets[PRESET_ID].enabled !== true
    || Object.keys(registry.presets).length !== 1) throw new Error("The Web Kit preset was not installed successfully.");
  for (const [relative, source] of preset.entries) {
    if (hash(read(`.specify/presets/${PRESET_ID}/${relative}`)) !== source.sha256) throw new Error(`Generated preset does not match bundled ${relative}.`);
  }
  for (const command of COMMANDS) {
    if (!read(skillPath(integration, command)).toString("utf8").includes(PRESET_MARKER)) throw new Error(`The Web Kit override for ${command} was not applied.`);
  }
  if (!read(SEEDS[0]).toString("utf8").includes(PRESET_MARKER)) throw new Error("Spec Kit did not seed the Web Kit constitution template.");

  // v1.5.0 records stock hashes before init's preset registration. Record the
  // actual final generated skills in this isolated staging tree, never user files.
  const manifestName = `.specify/integrations/${integration}.manifest.json`;
  const manifest = parseJson(read(manifestName), "generated integration manifest");
  if (manifest.integration !== integration || manifest.version !== SPEC_KIT_VERSION || !manifest.files
    || Object.keys(manifest.files).length !== COMMANDS.length) throw new Error("Unexpected generated integration manifest.");
  for (const command of COMMANDS) {
    const relative = skillPath(integration, command);
    if (!Object.hasOwn(manifest.files, relative)) throw new Error("Generated integration manifest is missing a skill.");
    manifest.files[relative] = hash(read(relative));
  }
  const content = json(manifest);
  entries.set(manifestName, { ...entries.get(manifestName), content, sha256: hash(content) });

  const managed = new Map();
  for (const [relative, value] of entries) {
    // The bundled SDD runner is not installed: Web Kit owns orchestration.
    if (relative.startsWith(".specify/workflows/")) continue;
    if (!managedPath(relative, integration) && !SEEDS.includes(relative)) throw new Error(`Unexpected generated path: ${relative}. No project files were installed.`);
    if (value.content.includes(Buffer.from(stage)) || value.content.includes(Buffer.from(preset.root))) {
      throw new Error(`Generated artifact contains a machine-local staging path: ${relative}`);
    }
    managed.set(relative, value);
  }
  return managed;
}

function same(a, b) { return a === null ? b === null : b !== null && a.sha256 === b.sha256 && a.mode === b.mode; }

function ensureDirectories(root, relative, created) {
  const parts = canonicalRelative(relative).split("/").slice(0, -1);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    const directory = safePath(root, current, "directory");
    try { fs.mkdirSync(directory); created.push(directory); }
    catch (error) { if (error.code !== "EEXIST") throw error; safePath(root, current, "directory"); }
  }
}

function replaceFile(root, relative, expected, next, created, io = {}) {
  ensureDirectories(root, relative, created);
  const filename = safePath(root, relative);
  if (!same(snapshot(root, relative), expected)) throw new Error(`Concurrent change detected at ${relative}; refusing to overwrite it.`);
  if (next === null) { fs.unlinkSync(filename); return; }
  const tempName = `${relative}.web-kit-${crypto.randomUUID()}.tmp`;
  const temporary = safePath(root, tempName);
  const temporaryKey = `${root}\0${tempName}`;
  let owned = false;
  try {
    // Check the actual random name, not just a representative pattern, before
    // any private bytes exist in a path a concurrent `git add .` could see.
    io.protect?.(root, relative, tempName);
    const fd = fs.openSync(temporary, "wx", next.mode);
    owned = true;
    io.temporaries?.set(temporaryKey, { root, relative: tempName, expected: next });
    try { fs.writeFileSync(fd, next.content); fs.fchmodSync(fd, next.mode); }
    finally { fs.closeSync(fd); }
    safePath(root, relative);
    if (!same(snapshot(root, relative), expected)) throw new Error(`Concurrent change detected at ${relative}; refusing to overwrite it.`);
    fs.renameSync(temporary, filename);
    owned = false;
    io.temporaries?.delete(temporaryKey);
  } finally {
    // An exclusive-create failure must never delete another writer's file.
    if (owned) {
      try { fs.unlinkSync(temporary); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      io.temporaries?.delete(temporaryKey);
    }
  }
}

function gitInfo(root) {
  const git = trustedExecutable("git", root);
  if (!git) throw new Error("Local Spec Kit setup requires Git to protect private instructions.");
  const call = (args, options) => run(git, ["-c", "core.fsmonitor=false", ...args], root, options);
  let repo;
  try { repo = fs.realpathSync(call(["rev-parse", "--show-toplevel"]).stdout.trim()); }
  catch { throw new Error("Local Spec Kit setup requires an existing Git checkout. Initialize Git, then retry setup."); }
  if (!inside(repo, root)) throw new Error("Git reported a root outside the selected project.");
  const common = fs.realpathSync(path.resolve(root, call(["rev-parse", "--git-common-dir"]).stdout.trim()));
  const exclude = path.resolve(root, call(["rev-parse", "--git-path", "info/exclude"]).stdout.trim());
  if (exclude !== path.join(common, "info", "exclude")) throw new Error("Git returned an unexpected local exclude path.");
  safePath(common, "info/exclude");
  return { repo, common, call };
}

function privatePaths(state, additional = []) {
  return [...new Set([...Object.keys(state.files), ...state.seeded_files, SPEC_KIT_STATE, ...additional])].sort();
}

function checkUntrackedPrivate(state, paths, info) {
  const protectedPaths = new Set(paths);
  const tracked = info.call(["ls-files", "--cached", "-z", "--", "."]).stdout.split("\0").filter(Boolean);
  const exposed = tracked.filter(relative => {
    if (protectedPaths.has(relative) || relative === LEGACY_SETUP_LOCK || relative.startsWith(LEGACY_SETUP_LOCK + "/")) return true;
    const temporary = relative.match(/^(.*)\.web-kit-[a-f0-9-]{36}\.tmp$/);
    if (!temporary) return false;
    const base = temporary[1];
    // Also catch a leaked temporary for an obsolete owned file, not only the
    // paths in the current manifest. Never remove anything from the index.
    try { return protectedPaths.has(base) || managedPath(base, state.integration) || SEEDS.includes(base) || base === SPEC_KIT_STATE; }
    catch { return false; }
  });
  if (exposed.length) throw new Error(`Local Spec Kit has tracked team files or private temporary artifacts: ${exposed.join(", ")}. The index was preserved.`);
}

function checkIgnored(paths, info) {
  const input = paths.join("\0") + "\0";
  let ignored;
  try { ignored = new Set(info.call(["check-ignore", "--no-index", "-z", "--stdin"], { input }).stdout.split("\0").filter(Boolean)); }
  catch { throw new Error("Git does not protect the private Spec Kit files from normal staging."); }
  if (paths.some(relative => !ignored.has(relative))) throw new Error("A Git ignore rule exposes private Spec Kit files or temporary artifacts. No private setup can be enabled until the conflict is resolved.");
}

function checkPrivate(root, state, info = gitInfo(root), additional = []) {
  const paths = privatePaths(state, additional);
  checkUntrackedPrivate(state, paths, info);
  checkIgnored([...paths.flatMap(relative => [relative, `${relative}.web-kit-${TEMPORARY_PROBE}.tmp`]), `${LEGACY_SETUP_LOCK}/owner.json`], info);
}

function excludeChange(root, state, additional = []) {
  const info = gitInfo(root);
  const paths = privatePaths(state, additional);
  checkUntrackedPrivate(state, paths, info);
  const before = snapshot(info.common, "info/exclude");
  const text = before?.content.toString("utf8") || "";
  const lines = new Set(text.split(/\r?\n/));
  const exactPattern = relative => "/" + posix(path.relative(info.repo, path.join(root, relative))).replace(/[\\*?\[\]]/g, "\\$&");
  const patterns = paths.flatMap(relative => [exactPattern(relative), exactPattern(relative) + ".web-kit-*.tmp"]);
  // Protect leftovers from the previous in-worktree lock layout as well.
  patterns.push(exactPattern(LEGACY_SETUP_LOCK) + "/");
  const additions = patterns.filter(pattern => !lines.has(pattern));
  const content = additions.length ? Buffer.from(text + (text && !text.endsWith("\n") ? "\n" : "")
    + "# Web Kit optional Spec Kit private artifacts\n" + additions.join("\n") + "\n") : before?.content;
  return { info, entry: additions.length ? { root: info.common, relative: "info/exclude", before,
    after: { content, sha256: hash(content), mode: before?.mode ?? 0o600 } } : null };
}

function withSetupLock(root, operation) {
  // The lock is created before exclusions. Keep its metadata outside the
  // working tree so normal staging can never capture it, including in linked
  // worktrees and nested Web Kit installations.
  const lockRoot = temporaryRoot(root);
  const lockName = `web-kit-speckit-setup-${hash(root).slice(0, 32)}.lock`;
  const lock = safePath(lockRoot, lockName, "directory");
  const token = crypto.randomUUID();
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`Another Spec Kit setup holds ${lock}. If an earlier process exited unexpectedly, inspect that lock before removing it.`);
  }
  try {
    fs.writeFileSync(path.join(lock, "owner.json"), json({ pid: process.pid, host: os.hostname(), token }), { flag: "wx", mode: 0o600 });
    return operation();
  } finally {
    try {
      const owner = readObject(lockRoot, `${lockName}/owner.json`);
      if (owner?.token === token) { fs.unlinkSync(path.join(lock, "owner.json")); fs.rmdirSync(lock); }
    } catch { /* Preserve a lock whose ownership changed rather than remove another writer. */ }
  }
}

function refreshPrivateExclusions(root, state) {
  return withSetupLock(root, () => {
    if (JSON.stringify(readState(root)) !== JSON.stringify(state)) throw new Error("Spec Kit setup state changed while checking privacy. Retry against the new state.");
    const privacy = excludeChange(root, state);
    const created = [];
    let written = false;
    try {
      if (privacy.entry) {
        replaceFile(privacy.entry.root, privacy.entry.relative, privacy.entry.before, privacy.entry.after, created);
        written = true;
      }
      checkPrivate(root, state, privacy.info);
      return Boolean(privacy.entry);
    } catch (error) {
      if (written) replaceFile(privacy.entry.root, privacy.entry.relative, privacy.entry.after, privacy.entry.before, created);
      throw error;
    }
  });
}

function ownedHealth(root, state) {
  const missing = [], modified = [];
  for (const [relative, expected] of Object.entries(state.files)) {
    const current = snapshot(root, relative);
    if (!current) missing.push(relative);
    else if (!ownedMatches(current, expected, state.ownership_format)) modified.push(relative);
  }
  return { missing, modified };
}

export function getSpecKitStatus(project) {
  const result = { schema_version: 1, provider: "speckit", enabled: false, status: "disabled", integration: null,
    spec_kit_version: null, pinned_version: SPEC_KIT_VERSION, missing: [], modified: [], errors: [], warnings: [], preset_update_available: false };
  try {
    const root = projectRoot(project);
    const state = readState(root);
    result.uv_available = Boolean(trustedExecutable("uv", root));
    if (!state) return result;
    Object.assign(result, { enabled: state.enabled, integration: state.integration, spec_kit_version: state.spec_kit_version,
      instruction_scope: state.instruction_scope, spec_kit_commit: state.spec_kit_commit, ...ownedHealth(root, state) });
    // Authored policy is mutable, but it must not turn into a linked read outside the project.
    for (const relative of SEEDS) snapshot(root, relative);
    if (state.spec_kit_version !== SPEC_KIT_VERSION || state.spec_kit_commit !== SPEC_KIT_COMMIT) result.errors.push("Configured Spec Kit release differs from the supported pin. Run explicit Spec Kit setup to upgrade.");
    if (state.instruction_scope !== instructionScope(root)) result.errors.push("The Web Kit instruction scope changed. Review Spec Kit privacy and rerun explicit setup.");
    if (state.instruction_scope === "local") {
      try { checkPrivate(root, state); } catch (error) { result.errors.push(error.message); }
    }
    try { result.preset_update_available = !presetMatches(presetFiles(PRESET_DIRECTORY), state); }
    catch (error) { result.warnings.push(error.message); }
    if (result.preset_update_available) result.warnings.push("An updated Web Kit preset is available; run speckit setup explicitly to refresh owned files.");
    result.status = !state.enabled ? "disabled" : result.errors.length || result.missing.length || result.modified.length ? "needs-attention" : "ready";
  } catch (error) { result.status = "needs-attention"; result.errors.push(error.message); }
  return result;
}

function assertEnabled(root) {
  const status = getSpecKitStatus(root);
  if (!status.enabled) throw new Error("Spec Kit planning is not enabled for this project. Run speckit setup to opt in.");
  if (status.status !== "ready") throw new Error("Spec Kit setup needs attention. Run speckit status --json; ordinary Web Kit and direct PR commands remain available.");
  return status;
}

export async function setupSpecKit(project, options = {}, dependencies = {}) {
  const root = projectRoot(project);
  if (readObject(root, ".agent-kit.json", true).kit !== "web-dev-agent-kit") throw new Error("Install Web Kit before enabling Spec Kit planning.");
  safePath(root, ".agent-core", "directory");
  const previous = readState(root);
  const integration = options.integration ?? previous?.integration ?? "codex";
  if (!INTEGRATIONS.has(integration)) throw new Error("--integration must be codex or claude.");
  if (previous && previous.integration !== integration) throw new Error(`This project already uses the ${previous.integration} integration. Automatic integration switching is not supported; existing skills were preserved.`);
  const scope = instructionScope(root);
  const preset = presetFiles(options.presetDirectory || PRESET_DIRECTORY);
  if (previous) {
    const health = ownedHealth(root, previous);
    if (health.modified.length) throw new Error(`Modified Spec Kit managed files were preserved: ${health.modified.join(", ")}. Use project template overrides or restore the owned files before refreshing.`);
    if (previous.enabled && previous.spec_kit_version === SPEC_KIT_VERSION && previous.spec_kit_commit === SPEC_KIT_COMMIT
      && presetMatches(preset, previous) && previous.instruction_scope === scope && health.missing.length === 0) {
      const changed = scope === "local" ? refreshPrivateExclusions(root, previous) : false;
      return { ...getSpecKitStatus(root), changed };
    }
  }
  const stage = fs.mkdtempSync(path.join(temporaryRoot(root), "web-kit-speckit-"));
  let retainRecovery = false;
  try {
    await (dependencies.generate || generateSpecKit)(stage, { integration, presetDirectory: preset.root, project: root });
    const generated = validateGenerated(stage, integration, preset);
    return withSetupLock(root, () => {
      const currentState = readState(root);
      if (JSON.stringify(currentState) !== JSON.stringify(previous)) throw new Error("Spec Kit setup state changed while scaffolding. Retry against the new state.");
      const plan = [];
      const files = {};
      const seeded = new Set(previous?.seeded_files || []);
      const preserveConstitution = snapshot(root, SEEDS[0]) !== null;
      for (const [relative, value] of generated) {
        const current = snapshot(root, relative);
        if (SEEDS.includes(relative)) {
          if (preserveConstitution || current) continue;
          seeded.add(relative);
        } else {
          const expected = previous?.files[relative];
          if (current && (!expected || !ownedMatches(current, expected, previous.ownership_format))) throw new Error(`Spec Kit setup conflicts with an existing or modified file: ${relative}. No project files were changed.`);
          files[relative] = ownedFingerprint(value, expected);
        }
        if (!ownedMatches(current, ownedFingerprint(value), OWNERSHIP_FORMAT)) plan.push({ root, relative, before: current, after: value });
      }
      for (const [relative, expected] of Object.entries(previous?.files || {})) {
        if (generated.has(relative)) continue;
        const current = snapshot(root, relative);
        if (current && !ownedMatches(current, expected, previous.ownership_format)) throw new Error(`An obsolete Spec Kit file has local changes: ${relative}.`);
        if (current) plan.push({ root, relative, before: current, after: null });
      }
      const state = { schema_version: 1, ownership_format: OWNERSHIP_FORMAT, enabled: true, spec_kit_version: SPEC_KIT_VERSION, spec_kit_commit: SPEC_KIT_COMMIT,
        integration, instruction_scope: scope, preset_id: PRESET_ID, preset_version: PRESET_VERSION, preset_sha256: preset.sha256,
        installed_at: previous?.installed_at || new Date().toISOString(), files, seeded_files: [...seeded].sort() };
      const beforeState = snapshot(root, SPEC_KIT_STATE);
      const stateContent = json(state);
      // Include old paths so rollback of an obsolete file is private too.
      const priorPrivatePaths = previous ? privatePaths(previous) : [];
      const privacy = scope === "local" ? excludeChange(root, state, priorPrivatePaths) : null;
      const changes = privacy?.entry ? [privacy.entry, ...plan] : plan;
      const written = [], created = [];
      const io = { temporaries: new Map(), protect: privacy ? (writeRoot, relative, temporary) => {
        if (writeRoot === root) checkIgnored([relative, temporary], privacy.info);
      } : undefined };
      try {
        if (privacy?.entry) {
          replaceFile(privacy.entry.root, privacy.entry.relative, privacy.entry.before, privacy.entry.after, created, io);
          written.push(privacy.entry);
        }
        if (privacy) checkPrivate(root, state, privacy.info, priorPrivatePaths);
        for (const entry of plan) {
          replaceFile(entry.root, entry.relative, entry.before, entry.after, created, io);
          written.push(entry);
        }
        if (privacy) checkPrivate(root, state, privacy.info);
        // Activation is last. Failed generation/collision/rollback never enables the provider.
        const activation = { root, relative: SPEC_KIT_STATE, before: beforeState,
          after: { content: stateContent, sha256: hash(stateContent), mode: beforeState?.mode ?? 0o600 } };
        replaceFile(root, SPEC_KIT_STATE, activation.before, activation.after, created, io);
        written.push(activation);
        if (privacy) checkPrivate(root, state, privacy.info);
        return { ...getSpecKitStatus(root), changed: changes.length > 0 || !same(beforeState, activation.after) };
      } catch (error) {
        const failures = [];
        for (const entry of [...written].reverse().filter(entry => entry !== privacy?.entry)) {
          try { replaceFile(entry.root, entry.relative, entry.after, entry.before, created, io); }
          catch (rollbackError) { failures.push(`${entry.relative}: ${rollbackError.message}`); }
        }
        for (const [key, temporary] of io.temporaries) {
          try {
            const current = snapshot(temporary.root, temporary.relative);
            if (current && !same(current, temporary.expected)) throw new Error("Temporary content changed; preserved for recovery.");
            if (current) fs.unlinkSync(safePath(temporary.root, temporary.relative));
            io.temporaries.delete(key);
          } catch (cleanupError) { failures.push(`${temporary.relative}: ${cleanupError.message}`); }
        }
        // Keep privacy rules in place whenever a private file or temporary
        // could not be removed/restored. Removing them would expose leftovers.
        if (privacy?.entry && written.includes(privacy.entry) && !failures.length) {
          try { replaceFile(privacy.entry.root, privacy.entry.relative, privacy.entry.after, privacy.entry.before, created); }
          catch (rollbackError) { failures.push(`Local excludes: ${rollbackError.message}`); }
        }
        for (const directory of [...new Set(created)].reverse()) {
          try { fs.rmdirSync(directory); } catch (cleanupError) { if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(cleanupError.code)) failures.push(cleanupError.message); }
        }
        if (failures.length) {
          retainRecovery = true;
          fs.writeFileSync(path.join(stage, "web-kit-recovery.json"), json({ failures, originals: written.map(entry => ({
            path: entry.relative, root: entry.root, content_base64: entry.before?.content.toString("base64") ?? null, mode: entry.before?.mode ?? null,
          })) }), { mode: 0o600 });
          throw new Error(`${error.message} Concurrent changes prevented complete rollback; preserved recovery data at ${stage}.`);
        }
        throw error;
      }
    });
  } finally { if (!retainRecovery) fs.rmSync(stage, { recursive: true, force: true }); }
}

const HELP = `iHGEN Web Kit optional Spec Kit planning

Usage:
  npx @ihgen/web-kit speckit setup [--integration codex|claude]
  npx @ihgen/web-kit speckit status [--json]
  npx @ihgen/web-kit speckit context --task-id TASK-042 --feature specs/001-name [--json]
  npx @ihgen/web-kit speckit attach --task-id TASK-042 --feature specs/001-name [--json]

Options:
  --project <path>       Installed Web Kit project. Default: current directory.
  --integration <name>   Setup only. Default: configured integration, or codex.
  --task-id <id>         Existing LARGE/high-risk task for context or attach.
  --feature <path>       Project-relative specs/<feature> directory. Once attached, may be omitted.
  --json                Structured output.

Setup uses uv and a pinned Specify CLI ${SPEC_KIT_VERSION} in an isolated temporary
environment. It preserves project instructions and authored constitutions,
disables Spec Kit native events, and never starts a coding agent or Git workflow.
Local-instructions mode requires Git and verifies private local exclusions.
Status and artifact handoff are Node-only. Direct PR creation remains separate.
`;

export function parseSpecKitArguments(argv) {
  const args = [...argv];
  const command = args[0] && !args[0].startsWith("-") ? args.shift() : "status";
  if (!["setup", "status", "context", "attach", "help"].includes(command)) throw new Error(`Unknown speckit command: ${command}`);
  const values = { command };
  const allowed = new Set(["--project", ...(command === "setup" ? ["--integration"] : []),
    ...(["context", "attach"].includes(command) ? ["--task-id", "--feature"] : [])]);
  for (let i = 0; i < args.length; i += 1) {
    const separator = args[i].indexOf("=");
    const name = separator < 0 ? args[i] : args[i].slice(0, separator);
    const inline = separator < 0 ? undefined : args[i].slice(separator + 1);
    if (["--json", "--help", "-h"].includes(name) && inline === undefined) {
      const key = name === "--json" ? "json" : "help";
      if (Object.hasOwn(values, key)) throw new Error(`${name} may only be supplied once.`);
      values[key] = true;
    } else if (allowed.has(name)) {
      const key = name.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      if (Object.hasOwn(values, key)) throw new Error(`${name} may only be supplied once.`);
      const value = inline ?? args[++i];
      if (!value || value.startsWith("-") || /[\x00\r\n]/.test(value)) throw new Error(`${name} requires a value.`);
      values[key] = value;
    } else throw new Error(`Unknown ${command} option: ${args[i]}`);
  }
  if (command === "help") values.help = true;
  if (!values.help && ["context", "attach"].includes(command) && !values.taskId) throw new Error(`${command} requires --task-id.`);
  if (values.integration && !INTEGRATIONS.has(values.integration)) throw new Error("--integration must be codex or claude.");
  return values;
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseSpecKitArguments(argv);
  if (options.help) { console.log(HELP); return 0; }
  const project = path.resolve(options.project || process.cwd());
  let result;
  if (options.command === "setup") result = await setupSpecKit(project, { integration: options.integration });
  else if (options.command === "status") result = getSpecKitStatus(project);
  else {
    const root = projectRoot(project);
    assertEnabled(root);
    if (options.command === "context") {
      const { specKitContext } = await import("./speckit-handoff.mjs");
      result = specKitContext(root, { taskId: options.taskId, feature: options.feature });
    } else {
      const args = [path.join(HERE, "work-progress.mjs"), "speckit-import", "--project", root, "--task-id", options.taskId];
      if (options.feature) args.push("--feature", options.feature);
      const invocation = run(process.execPath, args, root);
      if (options.json) {
        try { result = JSON.parse(invocation.stdout); }
        catch { throw new Error("Artifact handoff returned invalid structured output."); }
      } else { process.stdout.write(invocation.stdout); return 0; }
    }
  }
  if (options.json || options.command === "context") console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Spec Kit planning: ${result.status}${result.integration ? ` (${result.integration}, ${result.spec_kit_version})` : ""}`);
    if (options.command === "setup") console.log(result.changed ? "Optional setup complete. Web Kit owns implementation, review, and PR creation." : "Already configured; no files changed.");
    for (const name of result.missing || []) console.log(`Missing: ${name}`);
    for (const name of result.modified || []) console.log(`Modified and preserved: ${name}`);
    for (const warning of [...(result.errors || []), ...(result.warnings || [])]) console.log(warning);
  }
  return result.status === "needs-attention" ? 1 : 0;
}

// Node resolves the module URL through a symlinked --project path. Compare real
// filenames as well so the installed CLI does not silently skip its main entry.
let isMain = false;
if (process.argv[1]) {
  try { isMain = fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { isMain = path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}
if (isMain) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(`[Web Kit Spec Kit] ${error.message}`); process.exitCode = 1; });
}
