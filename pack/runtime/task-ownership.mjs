// Who is implementing. Every way into an implementation phase goes through
// enterImplementation, so no path can skip the author record or the handoff check.
import crypto from "node:crypto";
import { measureChanges } from "./proof-of-done.mjs";

const IMPLEMENTING = new Set(["IMPLEMENTING", "FIXING"]);
const PLANNING = new Set(["QUEUED", "DISCOVERING", "PLANNING"]);
export const validAgent = name => /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,99}$/.test(name);
export function safeAgentName(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9._:-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 80);
  if (slug.length > 1) return slug;
  return "agent-" + (slug || crypto.createHash("sha256").update(String(name)).digest("hex").slice(0, 8));
}
// A name is stored only if a handoff can use it later.
export function assertAgentName(name) {
  if (!validAgent(name)) throw new Error(`Agent names use 2-100 letters, digits, '.', '_', ':' or '-'. Use --agent ${safeAgentName(name)}`);
}
// The same agent, whether it uses its saved name or the corrected form of it.
export const sameAgent = (saved, name) => saved === name || (Boolean(saved) && !validAgent(saved) && safeAgentName(saved) === name);
function adoptName(job, name) {
  const rename = value => value && sameAgent(value, name) ? name : value;
  job.implementation.last_author = rename(job.implementation.last_author);
  if (Array.isArray(job.implementation.authors)) job.implementation.authors = [...new Set(job.implementation.authors.map(rename))];
}
export function recordImplementationAuthor(job, agent) {
  if (!agent) return;
  // A later fix must not erase earlier implementers, including legacy jobs
  // that predate the authors array.
  const authors = Array.isArray(job.implementation.authors) ? job.implementation.authors : [];
  job.implementation.authors = [...new Set([...authors, job.implementation.last_author, agent].filter(Boolean))];
  job.implementation.last_author = agent;
}
export function assertMayImplement(job) {
  if (job.proof?.reason === "review-only") throw new Error("This is a review-only task and must stay read-only. Start a new task to change code.");
}

// Call before another agent becomes current. Whoever held the task while the code
// changed is a builder, in whatever phase that happened. Before implementation,
// writing the specification or plan does not count. `phase` is the phase being left.
export function changeHolder(job, project, next, phase = job.status) {
  if (!job.proof?.required || sameAgent(job.current_agent, next)) return;
  const { digest, code_digest: code } = measureChanges(project, job.proof.baseline);
  const holder = job.current_agent;
  const edited = PLANNING.has(phase) ? job.holder_code_digest !== code : job.holder_digest !== digest;
  if (holder && job.holder_digest && edited) {
    if (!job.implementation.last_author) recordImplementationAuthor(job, holder);
    else if (job.implementation.last_author !== holder) job.edited_by_others = true;
  }
  job.holder_digest = digest;
  job.holder_code_digest = code;
}

// `verify` returns the reasons why the current code cannot be built on.
export function enterImplementation(job, project, agent, verify) {
  assertMayImplement(job);
  if (!agent) return;
  if (job.proof?.required) {
    adoptName(job, agent);
    // A pending transfer names its sender even if nobody was implementing yet.
    const previous = job.implementation.last_author || job.transfer?.from;
    if (previous === agent) {
      // Resuming after passing the work on means new work, so that transfer is void.
      if (job.transfer?.from === agent) { delete job.transfer; job.handoff_revision = Number(job.handoff_revision || 0) + 1; }
    } else if (previous) {
      const command = `handoff --task-id ${job.task_id} --from "${previous}" --to ${agent} --step "<what ${previous} finished>"`;
      const refuse = reason => { throw new Error(`${agent} cannot take over from ${previous} yet: ${reason} Run: ${command} (or use --unfinished "<what is missing>" instead of --step). If ${previous} is still doing the work, record it with --agent.`); };
      const transfer = job.transfer;
      if (!transfer || transfer.from !== previous || transfer.to !== agent) refuse("the step has not been verified.");
      if (transfer.status === "VERIFIED" && measureChanges(project, job.proof.baseline).digest !== transfer.task_digest) refuse("the code changed after the step was verified.");
      const reasons = verify(job, project, transfer.status === "UNFINISHED");
      if (reasons.length) refuse(reasons.join(" "));
      delete job.transfer;
      if (!job.implementation.last_author) recordImplementationAuthor(job, previous);
    }
  }
  recordImplementationAuthor(job, agent);
}
// Safety net for every write: nobody may be implementing without being on record.
export function assertImplementerRecorded(job) {
  if (!job.proof?.required || !IMPLEMENTING.has(job.status) || !job.current_agent) return;
  if (job.implementation.last_author === job.current_agent || job.transfer?.to === job.current_agent) return;
  throw new Error(`${job.current_agent} is not recorded as the implementer. Run: update --task-id ${job.task_id} --status ${job.status} --agent ${safeAgentName(job.current_agent)}`);
}
