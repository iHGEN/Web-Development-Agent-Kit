// Per-task feature receipts are independent from PR approval. A consumer's
// receipt includes the versions of the providers it was checked against.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fingerprint } from "./chunk-state.mjs";
import { planImpact } from "./feature-impact.mjs";
import { localConsumers } from "./feature-imports.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function declared(job, snapshot) {
  const file = path.join(snapshot.project_root, ".agent-core", "features.json");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.size > 262144) throw new Error("Expected a regular features.json up to 256 KiB.");
    const definitions = JSON.parse(fs.readFileSync(file, "utf8"));
    planImpact(definitions, []);
    return definitions;
  }
  return (job.chunks || []).map(({ id, files, depends_on, requirements }) => ({
    id, depends_on, requirements, files: files.map(file => [snapshot.project_prefix, file].filter(Boolean).join("/")),
  }));
}

export function featureState(job, snapshot, roots = [], callers = [], repairLinks = [], observedReverts = new Map()) {
  const definitions = declared(job, snapshot);
  const byId = new Map(), owners = new Map();
  const add = ({ id, files, parent, depends_on = [], requirements }) => {
    if (requirements && (!Array.isArray(requirements) || requirements.some(x => typeof x !== "string"))) {
      throw new Error("Feature requirements must be an array of requirement IDs.");
    }
    byId.set(id, { id, files, parent, requirements, depends_on: [...new Set(depends_on)] });
    for (const file of files) {
      if (!owners.has(file)) owners.set(file, []);
      owners.get(file).push(id);
    }
  };
  definitions.forEach(add);
  // Paths that left the diff (for example a committed revert) still need
  // comparison against the previously reviewed version.
  const current = new Set(snapshot.files);
  const files = new Set([...current, ...(job.quality.feature_baseline || []).map(([file]) => file), ...observedReverts.keys()]);
  const variants = new Map(snapshot.publication_state.filter(p => p.variants).map(p => [p.file, p.variants]));
  const uncommitted = new Set(snapshot.publication_state
    .filter(p => p.variants || p.head_entry !== p.working_entry).map(p => p.file));
  const committedHead = id => byId.get(id).files.some(file => uncommitted.has(file)) ? null : snapshot.head;
  const selected = [...new Set(roots.flatMap(root => {
    if (files.has(root)) return [root];
    const candidates = byId.get(root)?.files.filter(file => files.has(file));
    if (!candidates?.length) throw new Error("Select a changed repository path or a feature with changed files: " + root);
    return candidates;
  }))];
  const register = file => {
    if (!owners.has(file)) {
      const id = "file-" + hash(file).slice(0, 20);
      if (byId.has(id)) throw new Error("Conflicting automatic feature ID.");
      add({ id, files: [file] });
    }
  };
  files.forEach(register);
  const additions = [...repairLinks, ...selected.flatMap(file => callers.map(caller => [file, caller]))];
  planImpact([], additions.flat());
  const links = new Map((job.quality.feature_links || []).map(pair => [JSON.stringify(pair), pair]));
  for (const [file, caller] of additions) {
    if (!files.has(caller) && !fingerprint(snapshot.repository_root, caller)) throw new Error("Missing declared caller: " + caller);
    links.set(JSON.stringify([file, caller]), [file, caller]);
  }
  for (const [file, caller] of links.values()) {
    register(file);
    register(caller);
    for (const id of owners.get(caller)) for (const dependency of owners.get(file)) {
      const target = byId.get(id);
      if (id !== dependency && !target.depends_on.includes(dependency)) target.depends_on.push(dependency);
    }
  }
  // Combine discovered and declared edges before traversing. This also covers
  // chains that alternate between a JS import and an application-level rule.
  for (const { provider, consumer } of localConsumers(snapshot.repository_root, [...owners.keys()], snapshot.publication_state)) {
    register(consumer);
    for (const id of owners.get(consumer)) for (const dependency of owners.get(provider)) {
      const target = byId.get(id);
      if (dependency !== id && !target.depends_on.includes(dependency)) target.depends_on.push(dependency);
    }
  }
  const features = [...byId.values()];
  const impact = planImpact(features, selected);
  const versions = new Map();
  const inputs = new Map();
  function version(file) {
    if (!versions.has(file)) versions.set(file, fingerprint(snapshot.repository_root, file));
    return versions.get(file);
  }
  // Propagate each input to its consumers including aggregate dependencies.
  // A stored digest can therefore go stale without any edit to the consumer.
  const parents = new Map();
  for (const { id, parent } of features) {
    if (parent) {
      if (!parents.has(parent)) parents.set(parent, []);
      parents.get(parent).push(id);
    }
  }
  function digest(id) {
    if (inputs.has(id)) return inputs.get(id);
    const depends = new Set([id]), aggregates = new Set();
    for (const key of depends) {
      const node = byId.get(key);
      for (const provider of node.depends_on) {
        depends.add(provider);
        aggregates.add(provider);
      }
      if (node.parent) depends.add(node.parent);
      for (const group of aggregates) for (const child of parents.get(group) || []) {
        aggregates.add(child);
        depends.add(child);
      }
    }
    const key = hash([snapshot.branch, snapshot.base_commit, snapshot.requirements_digest,
      [...depends].sort().map(name => {
        const node = byId.get(name);
        return [node, node.files.map(file => variants.has(file) ? [version(file), variants.get(file)] : version(file))];
      })]);
    inputs.set(id, key);
    return key;
  }
  const records = new Map((job.quality.feature_reviews || []).map(r => [r.id, r]));
  // Reverted inputs have left the PR diff. Each needs its own comparison
  // point, even if other selected features were checked at different commits.
  const reverted = new Map(observedReverts);
  for (const file of impact.files) {
    if (!files.has(file) || current.has(file) || reverted.has(file)) continue;
    const heads = new Set(owners.get(file).map(id => coveredHead(records.get(id))).filter(Boolean));
    reverted.set(file, heads.size === 1 ? [...heads][0] : null);
  }
  function status(id) {
    if (job.quality.known_findings?.some(f => f.severity !== "P3" && byId.get(id).files.includes(f.file))) return "FAIL";
    const entry = records.get(id);
    if (!entry) return "PENDING";
    return entry.digest === digest(id) ? entry.status : "STALE";
  }
  // Report parent progress without marking a whole group complete because
  // one child passed. The planner has already rejected containment cycles.
  function progress(id) {
    const children = parents.get(id);
    if (!children?.length) return status(id);
    const states = children.map(progress);
    if (byId.get(id).files.length) states.push(status(id));
    for (const problem of ["FAIL", "BLOCKED", "STALE"]) if (states.includes(problem)) return problem;
    return states.every(value => value === states[0]) ? states[0] : "PARTIAL";
  }
  return { ...impact, selected, features, digest, status, progress, version, committedHead, reverted, links: [...links.values()] };
}

// Older records stored the attempted HEAD even when coverage was incomplete.
export function coveredHead(record) {
  return record?.covered_head ?? (record?.status === "REVIEWED" ? record.head ?? null : null);
}

// Equivalent staging and publication need no new inspection. Once Git has
// the exact reviewed inputs, keep that commit for a future revert or deletion.
export function rememberCommitted(quality, state) {
  const selected = new Set(state.affected);
  let updated = false;
  for (const record of quality.feature_reviews) {
    if (!selected.has(record.id)) continue;
    const head = state.committedHead(record.id);
    if (!head || coveredHead(record) === head) continue;
    record.covered_head = head;
    updated = true;
  }
  return updated;
}

export function markFeatures(job, state, ids, status, runId, complete) {
  const records = new Map((job.quality.feature_reviews || []).map(r => [r.id, r]));
  for (const id of ids) {
    // Only this feature's local edits affect its patch baseline. A blocked
    // inspection keeps the last covered revision for a retry.
    const covered_head = complete ? state.committedHead(id) : coveredHead(records.get(id));
    records.set(id, { id, digest: state.digest(id), status, run_id: runId, covered_head });
  }
  job.quality.feature_reviews = [...records.values()];
  job.quality.feature_links = state.links;
}

// Full approvals seed checkpoints only for files the reviewer really covered.
// An optional map or import inventory failure cannot grant partial approval.
export function rememberFull(job, snapshot, report, runId) {
  const covered = new Set(report.files_reviewed);
  try {
    const state = featureState(job, snapshot);
    const ids = state.features.filter(f => f.files.length && f.files.every(file => covered.has(file))).map(f => f.id);
    markFeatures(job, state, ids, "REVIEWED", runId, true);
    job.quality.feature_baseline = workingVersions(snapshot);
    delete job.quality.feature_pending;
  } catch {
    job.quality.feature_reviews = [];
    delete job.quality.feature_baseline;
    delete job.quality.feature_pending;
  }
}

export function workingVersions(snapshot) {
  return snapshot.publication_state.map(({ file, working_entry, variants }) =>
    [file, variants ? hash([working_entry, variants]) : working_entry]);
}

// Establish an observation point for other, initially pending work, without
// granting it a receipt or advancing it when an unrelated file is reviewed.
export function advanceBaseline(quality, versions, files) {
  const covered = new Set(files);
  const previous = new Map(quality.feature_baseline);
  const pending = quality.feature_pending ?? (quality.feature_baseline ? [] : [...versions]);
  quality.feature_pending = pending.filter(([file]) => !covered.has(file));
  for (const file of covered) {
    if (versions.has(file)) previous.set(file, versions.get(file));
    else previous.delete(file);
  }
  quality.feature_baseline = [...previous];
}
