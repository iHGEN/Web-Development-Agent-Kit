// A checkpoint certifies only its declared inputs. PR readiness still needs a
// fresh whole-project check and the existing independent final review.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const hash = data => createHash("sha256").update(data).digest("hex");
const stopped = new Set(["CANCELLED", "FAILED", "BLOCKED", "WAITING_USER", "WAITING_EXTERNAL"]);
export const isStopped = status => stopped.has(status);
const safeId = /^[A-Za-z0-9_][A-Za-z0-9_:-]{0,79}$/;
const list = (v, limit, valid) => Array.isArray(v) && v.length <= limit
  && new Set(v).size === v.length && v.every(x => typeof x === "string" && valid(x));

function inputPath(name) {
  return name.length <= 512 && !/[\\:\x00-\x1f]/.test(name)
    && name.split("/").every(p => p && ![".", "..", ".git", ".agent-core"].includes(p.toLowerCase()));
}

export function parseChunks(raw, job) {
  if (!raw || raw.length > 65536) throw new Error("Provide a bounded --chunks JSON array.");
  const plan = JSON.parse(raw);
  if (!Array.isArray(plan) || !plan.length || plan.length > 20) throw new Error("Expected 1–20 coherent chunks.");
  const known = new Set(), requirements = new Set(job.quality.requirements.map(r => r.id));
  const chunks = plan.map(({ id, goal, files, check, depends_on = [], skills = [], requirements: refs = [] }) => {
    if (typeof id !== "string" || !safeId.test(id) || known.has(id)
      || typeof goal !== "string" || !goal.trim() || goal.length > 240
      || typeof check !== "string" || !safeId.test(check)
      || !list(files, 64, inputPath) || !files.length
      || !list(depends_on, 19, x => known.has(x))
      || !list(skills, 6, x => /^[\w-]+$/.test(x))
      || !list(refs, 64, x => requirements.has(x))) {
      throw new Error("Invalid chunk. Use unique IDs, a goal, relative files, a check, existing requirements and earlier dependencies.");
    }
    known.add(id);
    return { id, goal, files, check, depends_on, skills, requirements: refs };
  });
  assertCoverage(job, chunks);
  return chunks;
}

export function assertCoverage(job, plan = job.chunks) {
  // Old jobs and indivisible single-requirement changes keep their normal route.
  if (!plan && !(job.incremental && job.quality.required && job.quality.requirements.length > 1)) return;
  if (!plan?.length || job.quality.requirements.some(r => !plan.some(item => item.requirements.includes(r.id)))) {
    throw new Error("Register chunk-plan covering each requirement before implementing a multi-part formal task.");
  }
}

export function fingerprint(project, file) {
  if (!inputPath(file)) throw new Error("Invalid chunk input path.");
  let current = project;
  try {
    for (const segment of file.split("/")) {
      current = path.join(current, segment);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error("Use real project inputs, not symlinks: " + file);
    }
    const stat = fs.statSync(current);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error("Chunk input must be a file up to 8 MiB: " + file);
    return [stat.mode, hash(fs.readFileSync(current))];
  } catch (err) {
    if (err.code === "ENOENT") return null; // planned additions and deletions
    throw err;
  }
}

export function chunkState(project, job) {
  const cache = new Map(), byId = new Map();
  function input(file) {
    if (!cache.has(file)) cache.set(file, fingerprint(project, file));
    return cache.get(file);
  }
  const rows = job.chunks.map(item => {
    const deps = item.depends_on.map(id => byId.get(id));
    const definition = job.quality.required_checks.find(x => x.id === item.check);
    const inputs = item.files.map(f => [f, input(f)]);
    const criteria = item.requirements.map(id => {
      const { description, acceptance } = job.quality.requirements.find(r => r.id === id);
      return [id, description, acceptance];
    });
    const digest = hash(JSON.stringify([item.id, item.goal, item.check, inputs, input("package.json"),
      definition, criteria, deps.map(d => d.digest)]));
    const verified = item.pass?.digest === digest && deps.every(d => d.verified);
    const row = { item, digest, verified };
    byId.set(item.id, row);
    return row;
  });
  return { active: rows.find(r => !r.verified), verified: rows.filter(r => r.verified).length, total: rows.length };
}

// Bind the integrated result to the verified sequence that actually launched
// it, even when an overlapping replan has the same source and check name.
export function verifiedSequence(project, job) {
  if (!job.chunks || chunkState(project, job).active) return null;
  return hash(JSON.stringify(job.chunks.map(item => [item.id, item.pass.digest, item.pass.at])));
}

export function currentIntegration(job, digest) {
  const definition = job.quality.required_checks.find(c => c.id === job.integration?.check);
  return Boolean(job.integration?.status === "PASS" && digest && job.integration.source_digest === digest
    && job.integration.definition_digest === (definition ? hash(JSON.stringify(definition)) : null));
}

export function assertChunksComplete(project, job, digest) {
  assertCoverage(job);
  if (!job.chunks) return;
  const { active } = chunkState(project, job);
  if (active) throw new Error("Verify current chunk before final review: " + active.item.id);
  if (!currentIntegration(job, digest)) {
    throw new Error("Run the final integration check with check-run after all chunks pass.");
  }
}
