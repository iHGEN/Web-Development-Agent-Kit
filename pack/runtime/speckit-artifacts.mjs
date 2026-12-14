// Spec Kit artifacts are planning inputs. They never certify implementation or tests.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const MAX_DOCUMENT = 262144;
const MAX_MANIFEST = 524288;
const MAX_JOB = 8 * 1024 * 1024;
const REQUIREMENT_ID = /^REQ-[0-9]{3,6}$/;
const TASK_ID = /^T[0-9]{3,6}$/;
const hash = value => createHash("sha256").update(value).digest("hex");
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);

function taskId(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9._-]{1,120}$/.test(value) || [".", ".."].includes(value)) {
    throw new Error("Spec Kit needs an explicit valid --task-id.");
  }
  return value;
}

function featureDirectory(value) {
  if (typeof value !== "string" || !/^specs\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(value)) {
    throw new Error("Spec Kit --feature must be a project-relative specs/<feature-name> directory.");
  }
  return value;
}

// Check every path component. An internal symlink is unsuitable even if its
// current target happens to remain inside the project: it could redirect a write.
export function safeSpecKitPath(project, relative, { directory = false, optional = false } = {}) {
  if (typeof relative !== "string" || relative.length > 4096 || relative.includes("\\")
    || relative.includes("\0") || path.posix.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)
    || relative.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Unsafe Spec Kit artifact path.");
  }
  const root = fs.realpathSync(project);
  let current = root;
  const parts = relative.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error("Spec Kit artifacts and task state cannot use symlinks: " + relative);
      const needsDirectory = i < parts.length - 1 || directory;
      if (needsDirectory ? !stat.isDirectory() : !stat.isFile()) {
        throw new Error("Spec Kit path has an incompatible file type: " + relative);
      }
    } catch (error) {
      if (error.code !== "ENOENT" || !optional) throw error;
    }
  }
  return current;
}

function readFile(project, relative, limit, optional = false) {
  const file = safeSpecKitPath(project, relative, { optional });
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error("Spec Kit input exceeds its regular-file size limit: " + relative);
    const bytes = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw new Error("Spec Kit input grew beyond its size limit: " + relative);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
  } catch (error) {
    if (error.code === "ENOENT" && optional) return null;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function fields(value, allowed, description) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error("Invalid or unknown fields in " + description + ".");
  }
}

function text(value, field) {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > 1000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw new Error(field + " must be nonempty trimmed text of at most 1000 characters.");
  }
  return value;
}

export function specKitRequirementOccurs(content, id) {
  // IDs are already validated before constructing the expression.
  if (!REQUIREMENT_ID.test(id)) return false;
  return new RegExp("(?:^|[^a-zA-Z0-9_-])" + id + "(?=$|[^a-zA-Z0-9_-])").test(content);
}

function taskRows(content) {
  const ids = [];
  let fence = null;
  for (const line of String(content || "").split(/\r?\n/)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const row = /^\s*(?:[-*+]|[0-9]+[.)])\s+\[[ xX]\](.*)$/.exec(line);
    if (!row) continue;
    const id = /^\s+(T[0-9]{3,6})(?=\s|$)/.exec(row[1])?.[1];
    if (!id || ids.includes(id) || ids.length >= 500) {
      throw new Error("tasks.md contains an invalid, duplicate, or excessive task ID.");
    }
    ids.push(id);
  }
  return ids;
}

function taskContent(content) {
  // Recording task progress does not amend the plan or prove executed tests.
  return content?.replace(/^(\s*(?:[-*+]|[0-9]+[.)])\s+)\[[ xX]\](\s+T[0-9]{3,6}(?=\s|$))/gm, "$1[ ]$2") ?? null;
}

export function readSpecKitJob(project, id) {
  id = taskId(id);
  let job;
  try { job = JSON.parse(readFile(project, `.agent-core/state/jobs/${id}.json`, MAX_JOB)); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("Tracked task " + id + " does not exist; start it before selecting a Spec Kit feature.");
    throw error;
  }
  if (!plain(job) || job.task_id !== id || !(job.classification === "LARGE" || job.high_risk === true)
    || job.governance?.plan_mode !== "formal" || job.governance?.plan_validator_required !== true
    || job.quality?.required !== true) {
    throw new Error("Spec Kit planning attaches only to an existing LARGE/high-risk formal task. SMALL and ordinary MEDIUM tasks retain their normal workflow.");
  }
  return job;
}

export function specKitContext(project, { taskId: id, feature } = {}) {
  const job = readSpecKitJob(project, id);
  return contextForJob(project, job, feature);
}

function contextForJob(project, job, requestedFeature) {
  const feature = featureDirectory(requestedFeature ?? job.spec_kit?.feature_directory);
  if (job.spec_kit && job.spec_kit.feature_directory !== feature) {
    throw new Error("This task is already attached to a different Spec Kit feature; use its existing feature or a separate tracked task.");
  }
  const absolute = safeSpecKitPath(project, feature, { directory: true, optional: true });
  const paths = {
    spec: feature + "/spec.md", plan: feature + "/plan.md",
    tasks: feature + "/tasks.md", manifest: feature + "/web-kit.json",
  };
  for (const file of Object.values(paths)) safeSpecKitPath(project, file, { optional: true });
  return {
    schema_version: 1, provider: "speckit", task_id: job.task_id, feature_directory: feature, paths,
    environment: { SPECIFY_FEATURE_DIRECTORY: absolute, SPECIFY_FEATURE_NO_PERSIST: "1" },
  };
}

export function readSpecKitArtifacts(project, job, feature) {
  const context = contextForJob(project, job, feature);
  const content = {
    spec: readFile(project, context.paths.spec, MAX_DOCUMENT),
    plan: readFile(project, context.paths.plan, MAX_DOCUMENT, true),
    tasks: readFile(project, context.paths.tasks, MAX_DOCUMENT, true),
  };
  const manifest = JSON.parse(readFile(project, context.paths.manifest, MAX_MANIFEST));
  fields(manifest, ["schema_version", "task_id", "requirements", "tasks"], "web-kit.json");
  if (manifest.schema_version !== 1 || manifest.task_id !== job.task_id) {
    throw new Error("web-kit.json must use schema_version 1 and the same task_id as the tracked task.");
  }
  if (!Array.isArray(manifest.requirements) || !manifest.requirements.length || manifest.requirements.length > 100) {
    throw new Error("web-kit.json needs 1–100 explicitly defined requirements.");
  }
  const requirements = manifest.requirements.map(requirement => {
    fields(requirement, ["id", "description", "acceptance"], "a Spec Kit requirement");
    if (!REQUIREMENT_ID.test(requirement.id) || !specKitRequirementOccurs(content.spec, requirement.id)) {
      throw new Error("Each Spec Kit requirement needs a unique REQ-### ID present as an exact token in spec.md.");
    }
    return { id: requirement.id, description: text(requirement.description, "Requirement description"), acceptance: text(requirement.acceptance, "Requirement acceptance") };
  });
  const requirementIds = new Set(requirements.map(requirement => requirement.id));
  if (requirementIds.size !== requirements.length) throw new Error("Duplicate Spec Kit requirement ID.");
  if (manifest.tasks !== undefined && !Array.isArray(manifest.tasks)) throw new Error("web-kit.json tasks must be an array.");
  if ((manifest.tasks || []).length > 500) throw new Error("web-kit.json supports at most 500 task mappings.");
  const tasks = (manifest.tasks || []).map(task => {
    fields(task, ["id", "requirements"], "a Spec Kit task mapping");
    if (!TASK_ID.test(task.id) || !Array.isArray(task.requirements) || task.requirements.length > 100
      || task.requirements.some(id => !requirementIds.has(id)) || new Set(task.requirements).size !== task.requirements.length) {
      throw new Error("Spec Kit task mappings need a T### ID and distinct requirement IDs defined in web-kit.json.");
    }
    return { id: task.id, requirements: [...task.requirements].sort() };
  });
  const taskIds = new Set(tasks.map(task => task.id));
  const rows = taskRows(content.tasks);
  if (taskIds.size !== tasks.length || rows.length !== taskIds.size || rows.some(id => !taskIds.has(id))) {
    throw new Error("web-kit.json task IDs must match every checkbox task row in tasks.md exactly once.");
  }
  if (tasks.length && content.plan === null) throw new Error("A mapped task list requires the canonical plan.md.");
  const normalized = {
    schema_version: 1, task_id: job.task_id,
    requirements: requirements.sort((a, b) => a.id.localeCompare(b.id)),
    tasks: tasks.sort((a, b) => a.id.localeCompare(b.id)),
  };
  const digests = {
    spec: hash(content.spec), plan: content.plan === null ? null : hash(content.plan),
    tasks: content.tasks === null ? null : hash(taskContent(content.tasks)), manifest: hash(JSON.stringify(normalized)),
  };
  return { context, content, manifest: normalized, digests };
}

export function assertSpecKitArtifactsCurrent(project, job, { requirePlan = false } = {}) {
  if (!job.spec_kit) return;
  const mapping = job.spec_kit;
  if (mapping.schema_version !== 1 || !plain(mapping.digests) || !plain(mapping.paths)) {
    throw new Error("Spec Kit task mapping is invalid; attach its canonical artifacts again.");
  }
  if (job.quality?.spec?.file !== mapping.paths.spec) {
    throw new Error("Spec Kit requires the task's registered specification to remain its canonical spec.md; attach the feature again before validation.");
  }
  const current = readSpecKitArtifacts(project, job, mapping.feature_directory);
  if (Object.keys(current.digests).some(key => current.digests[key] !== mapping.digests[key])
    || Object.keys(current.context.paths).some(key => current.context.paths[key] !== mapping.paths[key])
    || current.manifest.requirements.some(requirement => {
      const registered = job.quality?.requirements?.find(item => item.id === requirement.id);
      return !registered || registered.description !== requirement.description || registered.acceptance !== requirement.acceptance;
    })) {
    throw new Error("Spec Kit planning artifacts changed; return to PLANNING, attach them again, and revalidate affected specification/plan approvals.");
  }
  if (requirePlan && (current.content.plan === null || current.content.tasks === null || !current.manifest.tasks.length)) {
    throw new Error("Spec Kit plan approval needs plan.md, tasks.md, and their explicit task mappings; attach them after planning.");
  }
}
