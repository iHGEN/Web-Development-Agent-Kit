// Recognize only a direct, complete shortcut instruction. Arbitrary prose,
// quoted examples and source text must never authorize fixes or publication.
const DIRECT_AUTOFIX = /^(?:please[ \t]+)?(?:review|check)[ \t]+(?:(?:these|my|the|current)[ \t]+)?changes[ \t]+(?:with[ \t]+)?(?:@autofix|#autofix|--auto-fix(?:=true|[ \t]+true)?|auto[ \t]+fix[ \t]+true)(?:[ \t]+(--no-pr(?:=true|[ \t]+true)?))?[.!]?$/i;
const DIRECT_READ_ONLY = /^(?:please[ \t]+)?(?:review|check)[ \t]+(?:(?:these|my|the|current)[ \t]+)?changes[ \t]+(?:with[ \t]+)?(?:--auto-fix(?:=false|[ \t]+false)|auto[ \t]+fix[ \t]+false)(?:[ \t]+--no-pr(?:=true|[ \t]+true)?)?[.!]?$/i;

export function resolveChangesReviewIntent(options) {
  const resolved = { ...options };
  const request = typeof options["--request"] === "string" ? options["--request"] : "";
  if (/[\r\n]/.test(request)) return resolved;
  // A caller may redundantly forward action flags. The user's exact original
  // read-only command must still prevent edits and publication if it conflicts.
  if (DIRECT_READ_ONLY.test(request.trim())) return { ...resolved, "--auto-fix": false };
  const direct = request.trim().match(DIRECT_AUTOFIX);
  if (!direct) return resolved;
  // An explicit read-only CLI override always wins over inferred fixing.
  if (!Object.hasOwn(resolved, "--auto-fix")) resolved["--auto-fix"] = true;
  if (resolved["--auto-fix"] && direct[1]) {
    if (resolved["--no-pr"] === false) {
      throw new Error("Conflicting PR instructions: the direct request includes --no-pr but the CLI disables it. No fixes or PR were started.");
    }
    resolved["--no-pr"] = true;
  }
  return resolved;
}
