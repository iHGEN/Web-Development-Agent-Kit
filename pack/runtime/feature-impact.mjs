// Exact repository paths only. This planner never reads source or expands globs.
function checkPath(file) {
  if (typeof file !== "string" || !file.trim() || file.length > 4096 || /[\\:*?\x00-\x1f]/.test(file)
    || file.split("/").some(part => !part || [".", "..", ".git"].includes(part.toLowerCase()))) {
    throw new Error("Expected an exact repository-relative file path.");
  }
}

function connect(index, key, id) {
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(id);
}

export function planImpact(features, changedPaths) {
  if (!Array.isArray(features) || !Array.isArray(changedPaths)) throw new Error("Expected arrays of features and changed paths.");
  const byId = new Map(), owners = new Map(), children = new Map(), consumers = new Map();
  const rooted = new Set();
  for (const feature of features) {
    const { id, files, depends_on = [] } = feature ?? {};
    if (typeof id !== "string" || !/^[\w][\w.:-]{0,119}$/.test(id) || byId.has(id)) {
      throw new Error("Invalid or duplicate feature ID.");
    }
    if (!Array.isArray(files) || !Array.isArray(depends_on)) throw new Error("Expected feature files and depends_on arrays.");
    byId.set(id, feature);
    for (const file of files) {
      checkPath(file);
      connect(owners, file, id);
    }
  }
  for (const { id, parent, depends_on = [] } of features) {
    if (parent === undefined) rooted.add(id);
    else {
      if (!byId.has(parent)) throw new Error("Unknown parent for feature " + id);
      connect(children, parent, id);
    }
    for (const dependency of depends_on) {
      if (!byId.has(dependency)) throw new Error("Unknown dependency for feature " + id);
      connect(consumers, dependency, id);
    }
  }

  // Sets double as queues: iteration visits newly added IDs just once.
  for (const id of rooted) for (const child of children.get(id) || []) rooted.add(child);
  if (rooted.size !== byId.size) throw new Error("Feature parent cycle detected.");

  const affected = new Set(), files = new Set(), unmapped = new Set();
  for (const file of changedPaths) {
    checkPath(file);
    files.add(file);
    if (!owners.has(file)) unmapped.add(file);
    else for (const owner of owners.get(file)) affected.add(owner);
  }
  // A direct edit to a parent's shared file can affect all its descendants.
  for (const id of affected) for (const child of children.get(id) || []) affected.add(child);

  // A child change reaches consumers of the aggregate, without selecting
  // the aggregate's own files or the child's siblings by containment alone.
  const signals = new Set(affected);
  for (const id of signals) {
    const parent = byId.get(id).parent;
    if (parent !== undefined) signals.add(parent);
    for (const consumer of consumers.get(id) || []) {
      affected.add(consumer);
      signals.add(consumer);
    }
  }
  for (const id of affected) for (const file of byId.get(id).files) files.add(file);
  return { affected: [...affected].sort(), files: [...files].sort(), unmapped: [...unmapped].sort() };
}
