// Shared evidence contract for the existing Code Reviewer and final readiness gate.
// Receipts describe observed local execution; they are not a trust boundary against
// someone with write access to this repository or proof that every bug was found.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { repositoryContext } from "../rules/project-paths.mjs";

export const REVIEW_SCHEMA = 1;
const PREFIX = ".agent-core/state/code-reviews/";
const MAX_ARTIFACT = 2 * 1024 * 1024;
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const text = value => typeof value === "string" && value.trim().length > 0 && value.length <= 16000;
const safeId = value => typeof value === "string" && /^[a-zA-Z0-9._-]{1,120}$/.test(value) && ![".", ".."].includes(value);
const safeRelative = value => typeof value === "string" && value.length > 0 && value.length <= 4096
  && !path.posix.isAbsolute(value) && !value.includes("\\") && !value.includes("\0")
  && !/^[a-zA-Z]:/.test(value) && !value.split("/").some(part => !part || part === "." || part === "..");

function git(project, args) {
  const r = spawnSync("git", args, { cwd: project, encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error("Cannot capture review Git evidence: " + (r.error?.message || r.stderr?.trim() || args[0]));
  return r.stdout;
}

function safeStatePath(project, relative, create = false) {
  if (!safeRelative(relative)) throw new Error("Invalid review evidence path.");
  const root = fs.realpathSync(project);
  const parts = relative.split("/");
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || (i < parts.length - 1 && !stat.isDirectory())) throw new Error("Review state cannot use symlinks or non-directory parents.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (create && i < parts.length - 1) fs.mkdirSync(current, { mode: 0o700 });
    }
  }
  return current;
}

function artifactPath(project, relative, create = false) {
  if (!relative?.startsWith(PREFIX) || relative.split("/").length !== 5 || !relative.endsWith(".json")) {
    throw new Error("Use a canonical code-review run artifact from .agent-core/state/code-reviews/<task>/<run>.json.");
  }
  return safeStatePath(project, relative, create);
}

export function loadReviewArtifact(project, relative, expectedHash = null) {
  const file = artifactPath(project, relative);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_ARTIFACT) throw new Error("Review artifact is not a bounded regular file.");
  const data = fs.readFileSync(file);
  if (expectedHash && hash(data) !== expectedHash) throw new Error("Stored review evidence was modified.");
  return JSON.parse(data);
}

export function reviewArtifactDigest(project, relative) {
  loadReviewArtifact(project, relative);
  return hash(fs.readFileSync(artifactPath(project, relative)));
}

export function readSpecificationFile(project, file) {
  if (!file) throw new Error("--file is required");
  const root = fs.realpathSync.native(project);
  const actual = fs.realpathSync.native(path.resolve(project, file));
  if (actual === root || !actual.startsWith(root + path.sep)) throw new Error("Specification must be a file within the project.");
  const stat = fs.statSync(actual);
  if (!stat.isFile() || stat.size > 262144) throw new Error("Specification must be a file of at most 256 KiB.");
  return { relative: path.relative(root, actual).split(path.sep).join("/"), content: fs.readFileSync(actual, "utf8") };
}

function specificationContentDigest(job, content) {
  const requirements = (job.quality?.requirements || []).map(r => [r.id, r.description, r.acceptance]);
  return hash(content + "\n" + JSON.stringify(requirements));
}

export function specificationDigest(job, project) {
  const file = job.quality?.spec?.file;
  return file ? specificationContentDigest(job, readSpecificationFile(project, file).content) : null;
}

function reviewSpecification(job, project) {
  const specification = job.quality?.spec;
  const file = specification?.file ? readSpecificationFile(project, specification.file) : null;
  return {
    required: Boolean(job.quality?.required), file: file?.relative || null,
    approval_status: specification?.validator?.status || null,
    approved_digest: specification?.validator?.digest || null,
    current_digest: file ? specificationContentDigest(job, file.content) : null,
  };
}

export function reviewRequirementsDigest(job, project) {
  return hash(JSON.stringify({
    task_id: job.task_id, title: job.title, pr_bound: Boolean(job.pr_bound),
    requirements: (job.quality?.requirements || []).map(r => [r.id, r.description, r.acceptance]),
    required_checks: job.quality?.required_checks || [],
    ...(job.chunks ? { chunks: job.chunks.map(({ pass, failure, ...item }) => item), integration: job.integration.check } : {}),
    specification: reviewSpecification(job, project),
    plan: job.governance?.plan_required ? {
      version: job.plan?.version, bullets: job.plan?.bullets, status: job.plan?.status,
      validator: job.governance.plan_validator_required ? {
        status: job.plan?.validator?.status, plan_version: job.plan?.validator?.plan_version,
        spec_digest: job.plan?.validator?.spec_digest,
      } : null,
    } : null,
  }));
}

export function reviewContextDigest(job, project) {
  const latest = new Map();
  for (const check of job.quality?.checks || []) latest.set(check.script, check);
  return hash(JSON.stringify({
    requirements_digest: reviewRequirementsDigest(job, project),
    verification: (job.quality?.requirements || []).map(r => [r.id, r.verification?.status,
      r.verification?.method, r.verification?.check_script, r.verification?.evidence,
      r.verification?.source_digest, r.verification?.change_digest]),
    checks: [...latest].sort(([a], [b]) => a.localeCompare(b)).map(([id, c]) =>
      [id, c.status, c.source_digest, c.change_digest, c.exit_code, c.definition_digest]),
  }));
}

function validPublicationState(state, files) {
  if (!Array.isArray(files) || !files.length || files.length > 5000
    || !Array.isArray(state) || state.length !== files.length) return false;
  const entry = value => value === null || (typeof value === "string"
    && /^(100644|100755|120000|160000) (?:[a-f0-9]{40}|[a-f0-9]{64}) 0$/.test(value));
  for (let i = 0; i < files.length; i++) {
    if (!safeRelative(files[i]) || (i > 0 && files[i - 1] >= files[i])
      || state[i]?.file !== files[i] || !entry(state[i].head_entry) || !entry(state[i].working_entry)) return false;
  }
  return true;
}

export function captureReviewSnapshot(project, job, sourceDigest, { allowEmpty = false } = {}) {
  if (!safeId(job.task_id) || typeof sourceDigest !== "function") throw new Error("Review needs a valid task and source fingerprint function.");
  const layout = repositoryContext(project);
  project = layout.projectRoot;
  const repository = layout.repositoryRoot;
  const scopePath = safeStatePath(project, `.agent-core/state/scope/${job.task_id}.json`);
  const scope = JSON.parse(fs.readFileSync(scopePath, "utf8"));
  if (!text(scope.base) || scope.base.startsWith("-")) throw new Error("Review has no safe comparison base.");
  const guard = path.join(project, ".agent-core/rules/scope-guard.mjs");
  const r = spawnSync(process.execPath, [guard, "check", "--task-id", job.task_id, "--project", project], {
    cwd: project, encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  if (allowEmpty && r.status === 1 && r.stdout) {
    const failure = JSON.parse(r.stdout);
    if (failure.verdict === "FAIL" && failure.publication_state?.length === 0
      && failure.errors?.length === 1 && failure.errors[0] === "No task changes found for a pre-PR review.") return null;
  }
  if (r.error || r.status !== 0) throw new Error("Review requires a passing current scope check: " + (r.error?.message || r.stdout || r.stderr));
  const checked = JSON.parse(r.stdout);
  if (checked.verdict !== "PASS" || !/^[a-f0-9]{64}$/.test(checked.change_digest || "")) throw new Error("Scope guard supplied no valid review fingerprint.");
  const branch = git(repository, ["branch", "--show-current"]).trim();
  const head = git(repository, ["rev-parse", "--verify", "HEAD"]).trim();
  const baseCommit = git(repository, ["rev-parse", "--verify", `${scope.base}^{commit}`]).trim();
  const mergeBase = baseCommit === head ? head : git(repository, ["merge-base", baseCommit, head]).trim();
  const index = git(repository, ["ls-files", "--stage", "-z"]);
  const names = args => git(repository, args).split("\0").filter(Boolean);
  const committed = new Set(mergeBase === head ? [] : names(["diff", "--name-only", "--no-renames", "-z", mergeBase, head]));
  const staged = new Set(names(["diff", "--cached", "--name-only", "--no-renames", "-z", head]));
  const paths = new Set([...committed, ...staged,
    ...names(["diff", "--name-only", "--no-renames", "-z"]),
    ...names(["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const records = git(repository, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]).split("\0").filter(Boolean);
  // Ignore only untracked bookkeeping. Projects that ignore state entirely
  // need no additional history queries. Keep this inventory independent of
  // the installed scope guard and compare the exact publication paths below.
  let tracked;
  const generated = file => {
    if (!file.startsWith(layout.statePrefix)) return false;
    tracked ??= new Set([
      ...git(repository, ["ls-files", "-z", "--", layout.statePrefix]).split("\0"),
      ...git(repository, ["ls-tree", "-r", "--name-only", "-z", head, "--", layout.statePrefix]).split("\0"),
      ...(mergeBase === head ? [] : git(repository, ["ls-tree", "-r", "--name-only", "-z", mergeBase, "--", layout.statePrefix]).split("\0")),
    ]);
    return !tracked.has(file);
  };
  const files = [...paths].filter(f => !generated(f)).sort();
  if (!files.length || files.length > 5000 || files.some(f => !safeRelative(f))) throw new Error("Review change list is empty, unsafe, or too large.");
  if (checked.publication_head !== head || !validPublicationState(checked.publication_state, files)) {
    throw new Error("Scope guard supplied no current publication evidence. Update the installed guard and rerun review on unchanged source.");
  }
  // Only retain extra Git versions which can publish different content.
  // Staging the already-reviewed working bytes must not invalidate a receipt.
  const stagedEntries = new Map();
  if (staged.size) for (const line of index.split("\0")) {
    const tab = line.indexOf("\t");
    const file = line.slice(tab + 1);
    if (tab >= 0 && staged.has(file)) stagedEntries.set(file, line.slice(0, tab));
  }
  for (const item of checked.publication_state) {
    const variants = {};
    if (committed.has(item.file) && item.head_entry !== item.working_entry) variants.head = item.head_entry;
    const entry = stagedEntries.get(item.file) ?? null;
    if (staged.has(item.file) && entry !== item.working_entry) variants.index = entry;
    if (Object.keys(variants).length) item.variants = variants;
  }
  const status = records.filter(entry => !generated(entry.slice(3))).join("\0");
  const source = sourceDigest(project);
  let priorFindings = job.quality?.known_findings || [];
  if (!Array.isArray(job.quality?.known_findings) && job.quality?.code_review?.report_path) {
    const previous = loadReviewArtifact(project, job.quality.code_review.report_path);
    if (previous.task_id !== job.task_id) throw new Error("Previous review belongs to another task.");
    priorFindings = previous.report?.findings || [];
  }
  const specification = reviewSpecification(job, project);
  if (specification.file && layout.projectPrefix) specification.file = layout.projectPrefix + "/" + specification.file;
  return {
    task_id: job.task_id, source_digest: source, change_digest: checked.change_digest,
    repository_root: repository, project_root: project, project_prefix: layout.projectPrefix,
    requirements_digest: reviewRequirementsDigest(job, project), evidence_digest: reviewContextDigest(job, project),
    specification,
    scope_digest: hash(JSON.stringify([scope.intent, scope.allowed_paths, scope.extensions, scope.base, scope.repository_root, scope.project_prefix])),
    base: scope.base, base_commit: baseCommit, branch, head, merge_base: mergeBase, files,
    publication_state: checked.publication_state,
    prior_findings: priorFindings,
    readonly_digest: hash(JSON.stringify([head, branch, index, status, source, checked.change_digest])),
  };
}

export function sameReviewSnapshot(a, b, readOnly = false) {
  const fields = ["task_id", "source_digest", "change_digest", "requirements_digest", "evidence_digest", "scope_digest", "base", "base_commit", "branch", "merge_base", "repository_root", "project_root"];
  if (readOnly) fields.push("readonly_digest");
  return fields.every(key => a?.[key] && a[key] === b?.[key]) && a?.project_prefix === b?.project_prefix && JSON.stringify(a.files) === JSON.stringify(b.files)
    && JSON.stringify(a.specification) === JSON.stringify(b.specification)
    && validPublicationState(a.publication_state, a.files) && validPublicationState(b.publication_state, b.files)
    // Compare the reviewed snapshot to the current one in that order. A partial
    // commit may leave other files pending, but any changed HEAD entry must now
    // publish that file's reviewed working content, mode, or deletion. Recording
    // every changed path also catches commits that revert to the merge base.
    && a.publication_state.every((before, i) => {
      const after = b.publication_state[i];
      return before.working_entry === after.working_entry
        && (before.head_entry === after.head_entry || before.working_entry === after.head_entry);
    });
}

function requireText(value, label) { if (!text(value)) throw new Error(`Review report requires ${label}.`); }
function requireArray(value, label, max = 5000) { if (!Array.isArray(value) || value.length > max) throw new Error(`Invalid review ${label}.`); }
function requirePath(value) { if (!safeRelative(value)) throw new Error("Review report contains an unsafe file path."); }

export function validateReviewReport(report, snapshot, job) {
  if (!report || report.schema_version !== REVIEW_SCHEMA) throw new Error("Unsupported code-review report schema.");
  requireText(report.summary, "a summary");
  for (const key of ["files_reviewed", "requirements", "scenarios", "boundaries", "findings", "prior_findings", "verification_gaps"]) requireArray(report[key], key);
  const gaps = [...report.verification_gaps];
  gaps.forEach(value => requireText(value, "verification gap details"));
  report.files_reviewed.forEach(requirePath);
  for (const file of snapshot.files) if (!report.files_reviewed.includes(file)) gaps.push("Changed file was not reviewed: " + file);
  if (snapshot.specification?.file && !report.files_reviewed.includes(snapshot.specification.file)) {
    gaps.push("Active specification was not reviewed: " + snapshot.specification.file);
  }
  const required = new Set((job.quality?.requirements || []).map(r => r.id));
  if (!required.size) gaps.push("No acceptance criteria registered.");
  const seen = new Set();
  let failed = false;
  for (const r of report.requirements) {
    if (!r || !required.has(r.id) || seen.has(r.id) || !["PASS", "FAIL", "BLOCKED"].includes(r.status)) throw new Error("Invalid or duplicate review requirement.");
    seen.add(r.id); requireText(r.evidence, "requirement evidence");
    if (r.status === "FAIL") failed = true;
    if (r.status === "BLOCKED") gaps.push(r.id + " could not be verified.");
  }
  for (const id of required) if (!seen.has(id)) gaps.push("Requirement was not reviewed: " + id);
  for (const c of report.scenarios) {
    if (!c || !required.has(c.requirement_id) || !["normal", "negative", "integration"].includes(c.kind)
      || !["PASS", "FAIL", "BLOCKED", "NOT_APPLICABLE"].includes(c.status)) throw new Error("Invalid review scenario.");
    for (const key of ["scenario", "expected", "observed", "evidence"]) requireText(c[key], "scenario " + key);
    if (c.kind === "normal" && c.status === "NOT_APPLICABLE") throw new Error("Normal acceptance behavior cannot be marked not applicable.");
    if (c.status === "FAIL") failed = true;
    if (c.status === "BLOCKED") gaps.push("Unverified scenario: " + c.scenario);
  }
  for (const id of required) for (const kind of ["normal", "negative", "integration"]) {
    if (!report.scenarios.some(c => c.requirement_id === id && c.kind === kind)) gaps.push(`${id} lacks ${kind} scenario evidence or an applicability explanation.`);
  }
  if (!report.boundaries.length) gaps.push("Affected interfaces were not assessed.");
  for (const b of report.boundaries) {
    if (!b || !["REVIEWED", "NOT_APPLICABLE", "LIMITED"].includes(b.status)) throw new Error("Invalid boundary assessment.");
    requireText(b.name, "boundary name"); requireText(b.evidence, "boundary evidence");
    requireArray(b.files, "boundary paths"); b.files.forEach(requirePath);
    if (b.status === "REVIEWED" && !b.files.length) throw new Error("Reviewed boundaries must identify their source paths.");
    if (b.status === "LIMITED") gaps.push("Interface review incomplete: " + b.name);
  }
  const resolved = new Set(job.quality?.finding_ledger?.entries.filter(e => e.status === "RESOLVED").map(e => e.id));
  const assessment = validateFindings(report, snapshot.prior_findings, resolved);
  failed ||= assessment.failed;
  gaps.push(...assessment.gaps);
  return {
    verdict: failed ? "NOT READY" : gaps.length ? "VERIFICATION BLOCKED" : "READY TO OPEN PR",
    reasons: [...(failed ? ["Confirmed blocking findings or failed acceptance scenarios remain."] : []), ...gaps],
  };
}

// Shared finding and disposition rules. The caller checks report coverage
// and supplies the applicable prior IDs for its own review scope.
export function validateFindings(report, previousFindings, resolved = new Set()) {
  let failed = false;
  const gaps = [];
  const findingIds = new Set();
  for (const f of report.findings) {
    if (!f || !safeId(f.id) || findingIds.has(f.id) || !["P0", "P1", "P2", "P3"].includes(f.severity)) throw new Error("Invalid or duplicate code-review finding.");
    findingIds.add(f.id); requirePath(f.file);
    if (resolved.has(f.id)) requireText(f.reopening_evidence, "new evidence for a reopened finding");
    if (!(Number.isSafeInteger(f.line) && f.line > 0) && !text(f.symbol)) throw new Error("Finding requires a line or symbol.");
    for (const key of ["title", "trigger", "impact", "evidence", "recommendation"]) requireText(f[key], "finding " + key);
    if (f.severity !== "P3") failed = true;
  }
  const previous = new Map((previousFindings || []).map(f => [f.id, f]));
  const dispositions = new Set();
  for (const d of report.prior_findings) {
    if (!d || !previous.has(d.id) || dispositions.has(d.id) || !["RESOLVED", "OPEN"].includes(d.status)) throw new Error("Invalid prior finding disposition.");
    dispositions.add(d.id); requireText(d.evidence, "prior finding disposition evidence");
    if (d.status === "OPEN" && !findingIds.has(d.id) && previous.get(d.id).kind === "external-observation") {
      gaps.push("External observation remains unverified: " + d.id + ". " + d.evidence);
    } else if ((d.status === "OPEN") !== findingIds.has(d.id)) {
      throw new Error("Prior finding disposition disagrees with current findings.");
    }
  }
  for (const id of previous.keys()) if (!dispositions.has(id)) gaps.push("Prior finding was silently omitted: " + id);
  return { failed, gaps };
}

function validateEnvelope(envelope, job) {
  if (!envelope || envelope.schema_version !== REVIEW_SCHEMA || envelope.task_id !== job.task_id || !safeId(envelope.run_id)) throw new Error("Review run does not match the task.");
  const p = envelope.provenance;
  if (!p || p.kind !== "provider-process" || !["codex", "claude", "gemini"].includes(p.provider)
    || p.fresh_session !== true || p.read_only !== true || !Number.isSafeInteger(p.pid) || p.pid <= 0 || p.exit_code !== 0
    || !Number.isFinite(Date.parse(p.started_at)) || !Number.isFinite(Date.parse(p.completed_at))
    || Date.parse(p.completed_at) < Date.parse(p.started_at)) throw new Error("Review has no valid fresh provider execution record.");
}

// Scoped reports must remain separate from whole-PR approval artifacts.
export function storeFeatureArtifact(project, taskId, runId, report) {
  if (!safeId(taskId) || !safeId(runId)) throw new Error("Invalid feature review identifiers.");
  const relative = `.agent-core/state/feature-reviews/${taskId}/${runId}.json`;
  const data = JSON.stringify(report) + "\n";
  if (Buffer.byteLength(data) > MAX_ARTIFACT) throw new Error("Feature report exceeds the evidence size limit.");
  fs.writeFileSync(safeStatePath(project, relative, true), data, { flag: "wx", mode: 0o600 });
  return relative;
}

export function storeReviewArtifact(project, job, envelope) {
  validateEnvelope(envelope, job);
  if (!validPublicationState(envelope.snapshot?.publication_state, envelope.snapshot?.files)) {
    throw new Error("Review snapshot requires complete publication evidence.");
  }
  const result = validateReviewReport(envelope.report, envelope.snapshot, job);
  if (envelope.verdict !== result.verdict) throw new Error("Review verdict disagrees with its evidence.");
  const relative = `${PREFIX}${job.task_id}/${envelope.run_id}.json`;
  const data = JSON.stringify(envelope, null, 2) + "\n";
  if (Buffer.byteLength(data) > MAX_ARTIFACT) throw new Error("Review artifact exceeds the evidence size limit.");
  fs.writeFileSync(artifactPath(project, relative, true), data, { flag: "wx", mode: 0o600 });
  return relative;
}

export function validateReviewArtifact(project, relative, job, snapshot, expectedHash = null) {
  const envelope = loadReviewArtifact(project, relative);
  validateEnvelope(envelope, job);
  if (relative !== `${PREFIX}${job.task_id}/${envelope.run_id}.json`) throw new Error("Review artifact location does not match its run.");
  const digest = reviewArtifactDigest(project, relative);
  if (expectedHash && digest !== expectedHash) throw new Error("Stored review evidence was modified.");
  if (!sameReviewSnapshot(envelope.snapshot, snapshot)) throw new Error("Review evidence is stale against the code, committed versions, base, specification, plan, requirements, or checks.");
  const result = validateReviewReport(envelope.report, envelope.snapshot, job);
  if (envelope.verdict !== result.verdict) throw new Error("Review verdict disagrees with its evidence.");
  return { envelope, digest, ...result };
}
