// Import one canonical Spec Kit artifact set into the existing tracked job.
// The work-progress caller owns the final optimistic, locked job-state write.
import path from "node:path";
import { runQualityCommand, invalidatePlan } from "./quality-pipeline.mjs";
import { readSpecKitArtifacts, readSpecKitJob, safeSpecKitPath, specKitRequirementOccurs } from "./speckit-artifacts.mjs";

export { specKitContext, assertSpecKitArtifactsCurrent } from "./speckit-artifacts.mjs";

function parseOptions(project, args) {
  const values = {};
  for (let i = 0; i < args.length; i++) {
    const separator = args[i].indexOf("=");
    const name = separator < 0 ? args[i] : args[i].slice(0, separator);
    if (!["--task-id", "--feature", "--project"].includes(name) || Object.hasOwn(values, name)) {
      throw new Error("Unknown or repeated speckit-import option: " + name);
    }
    const value = separator < 0 ? args[++i] : args[i].slice(separator + 1);
    if (!value || value.startsWith("--") || value.includes("\0")) throw new Error(name + " requires a value.");
    values[name] = value;
  }
  if (values["--project"] && path.resolve(values["--project"]) !== path.resolve(project)) throw new Error("Spec Kit project arguments disagree.");
  return { taskId: values["--task-id"], feature: values["--feature"] };
}

function validateExistingRequirements(job, snapshot) {
  const requirements = job.quality?.requirements;
  if (!Array.isArray(requirements) || new Set(requirements.map(item => item?.id)).size !== requirements.length) {
    throw new Error("Existing requirement state is invalid; repair the tracked task before attaching Spec Kit.");
  }
  for (const requirement of requirements) {
    if (!specKitRequirementOccurs(snapshot.content.spec, requirement.id)) {
      throw new Error("The canonical spec must preserve every registered requirement, including " + requirement.id + ". No requirements are silently deleted.");
    }
  }
  const incoming = new Set(snapshot.manifest.requirements.map(item => item.id));
  if (job.spec_kit?.requirement_ids?.some(id => !incoming.has(id))) {
    throw new Error("web-kit.json removed or renamed an imported requirement. Preserve its ID and revise its acceptance criteria explicitly; use a new tracked task for a replacement scope.");
  }
}

export function importSpecKitFeature(project, options, loadJob, writeJob) {
  if (typeof loadJob !== "function" || typeof writeJob !== "function") throw new Error("Spec Kit handoff must use the work-progress job transaction.");
  // Validate state paths before the existing runtime reads or writes them.
  const saved = readSpecKitJob(project, options?.taskId);
  safeSpecKitPath(project, ".agent-core/state/metrics/workflow-efficiency.json", { optional: true });
  const { job } = loadJob(project, saved.task_id);
  if (job.revision !== saved.revision) throw new Error("Concurrent job update detected; retry the Spec Kit handoff.");
  const snapshot = readSpecKitArtifacts(project, job, options?.feature);
  validateExistingRequirements(job, snapshot);

  const existing = new Map(job.quality.requirements.map(requirement => [requirement.id, requirement]));
  const added = snapshot.manifest.requirements.filter(requirement => !existing.has(requirement.id));
  const revised = snapshot.manifest.requirements.filter(requirement => {
    const old = existing.get(requirement.id);
    return old && (old.description !== requirement.description || old.acceptance !== requirement.acceptance);
  });
  const previous = job.spec_kit;
  const specificationChanged = !previous || job.quality.spec.file !== snapshot.context.paths.spec
    || previous.digests?.spec !== snapshot.digests.spec || added.length > 0 || revised.length > 0;
  const planChanged = !previous || previous.digests?.plan !== snapshot.digests.plan
    || previous.digests?.tasks !== snapshot.digests.tasks
    || JSON.stringify(previous.tasks) !== JSON.stringify(snapshot.manifest.tasks);
  const mappingChanged = !previous || previous.schema_version !== 1 || previous.digests?.manifest !== snapshot.digests.manifest
    || JSON.stringify(previous.paths) !== JSON.stringify(snapshot.context.paths)
    || JSON.stringify(previous.requirement_ids) !== JSON.stringify(snapshot.manifest.requirements.map(requirement => requirement.id));
  const changed = specificationChanged || planChanged || mappingChanged;
  const result = {
    ...snapshot.context, changed, added_requirements: added.map(requirement => requirement.id),
    revised_requirements: revised.map(requirement => requirement.id),
    specification_approval_invalidated: Boolean(changed && specificationChanged),
    plan_approval_invalidated: Boolean(changed && (specificationChanged || planChanged)),
    note: "Planning artifacts are attached only. Existing validators, executed checks, findings, and the explicit PR route retain their normal responsibilities.",
  };
  // A repeat attach is a read, including during implementation. In particular,
  // checking a task checkbox never erases prior approval or verification.
  if (!changed) return result;
  if (!["QUEUED", "DISCOVERING", "PLANNING"].includes(job.status) || (revised.length && job.status !== "PLANNING")) {
    throw new Error("Return this task to PLANNING before attaching changed Spec Kit artifacts or requirement definitions.");
  }

  // Every command runs its established validation/invalidation against one
  // in-memory job. A later failure leaves the original job entirely untouched.
  const stagedLoad = () => ({ job });
  const stagedWrite = () => {};
  const stage = (command, args) => runQualityCommand(project, command, ["--task-id=" + job.task_id, ...args], stagedLoad, stagedWrite);
  if (specificationChanged) stage("spec-set", ["--file=" + snapshot.context.paths.spec]);
  for (const requirement of added) {
    stage("requirement-add", ["--id=" + requirement.id, "--description=" + requirement.description, "--acceptance=" + requirement.acceptance]);
  }
  for (const requirement of revised) {
    stage("requirement-revise", ["--id=" + requirement.id, "--description=" + requirement.description,
      "--acceptance=" + requirement.acceptance, "--evidence=Explicit Spec Kit manifest amendment in " + snapshot.context.paths.manifest]);
  }
  if (planChanged && !specificationChanged) invalidatePlan(job);
  job.spec_kit = {
    schema_version: 1, feature_directory: snapshot.context.feature_directory,
    paths: snapshot.context.paths, digests: snapshot.digests,
    requirement_ids: snapshot.manifest.requirements.map(requirement => requirement.id),
    tasks: snapshot.manifest.tasks, attached_at: new Date().toISOString(),
  };
  // Do not publish a mixed snapshot if an author edited any input during import.
  const fresh = readSpecKitArtifacts(project, job, snapshot.context.feature_directory);
  if (Object.keys(snapshot.digests).some(key => snapshot.digests[key] !== fresh.digests[key])) {
    throw new Error("Spec Kit inputs changed during handoff; no task state was written. Retry after editing completes.");
  }
  writeJob(project, job);
  return result;
}

export function runSpecKitImport(project, args, loadJob, writeJob) {
  return importSpecKitFeature(project, parseOptions(project, args), loadJob, writeJob);
}
