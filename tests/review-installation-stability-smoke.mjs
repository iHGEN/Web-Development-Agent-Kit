#!/usr/bin/env node
// Portable recovery tests. These do not establish native sandbox enforcement.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { captureRuntimeInstallation, withStableRuntimeInstallation } from "../pack/runtime/review-sandbox.mjs";

if (process.platform === "win32") {
  console.log("Runtime installation stability: NOT RUN (requires POSIX file ownership and permissions).");
} else {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "web-kit-runtime-stability-")));
  const repositoryRoot = path.join(root, "repository with spaces");
  const codexHome = path.join(root, "provider-home");
  const evidenceDirectory = path.join(root, "evidence");
  const installationFile = path.join(codexHome, "installation_id");
  const policyFile = path.join(codexHome, "config.toml");
  const installationId = crypto.randomUUID();
  const identityHash = crypto.createHash("sha256").update(installationId).digest("hex");
  const policyText = 'sandbox_mode = "read-only"\n';
  const originalNow = Date.now;
  const originalOpenDirectory = fs.opendirSync;
  const originalRead = fs.readSync;
  const options = () => ({ codexHome, repositoryRoot, evidenceDirectory, policyFiles: [policyFile], deadline: Date.now() + 60000 });
  const capture = (stateOptions, installationAnchor) => captureRuntimeInstallation({ ...stateOptions, installationAnchor });
  const resetInstallation = () => {
    fs.rmSync(installationFile, { force: true });
    fs.writeFileSync(installationFile, installationId, { flag: "wx", mode: 0o644 });
    fs.chmodSync(installationFile, 0o644);
  };
  const touchInstallation = () => {
    const stat = fs.statSync(installationFile);
    // Move mtime by a full second so this is deterministic on coarse filesystems.
    fs.utimesSync(installationFile, stat.atime, new Date(stat.mtimeMs + 1000));
  };
  const assertSafeDiagnostic = error => {
    assert(!error.message.includes(installationId), "Diagnostics must not disclose the runtime UUID.");
    assert(!error.message.includes(identityHash), "Diagnostics must not disclose the runtime identity hash.");
    return true;
  };
  const timestampFailure = error => {
    assert.equal(error.code, "CODEX_RUNTIME_INSTALLATION_CHANGED");
    assert.equal(error.metadataOnly, true);
    assert(error.changedFields.length > 0);
    assert(error.changedFields.every(field => ["mtime_ms", "ctime_ms"].includes(field)));
    return assertSafeDiagnostic(error);
  };
  const replaceInstallation = () => {
    const replacement = path.join(codexHome, "replacement");
    fs.writeFileSync(replacement, installationId, { flag: "wx", mode: 0o644 });
    fs.chmodSync(replacement, 0o644);
    fs.renameSync(replacement, installationFile);
  };
  let cases = 0;

  try {
    for (const directory of [repositoryRoot, codexHome, evidenceDirectory]) fs.mkdirSync(directory);
    fs.writeFileSync(path.join(repositoryRoot, "source.txt"), "reviewed source\n");
    fs.writeFileSync(policyFile, policyText);
    resetInstallation();

    let attempts = 0;
    let stateOptions = options();
    const unchanged = await withStableRuntimeInstallation(stateOptions, installationAnchor => {
      attempts++;
      assert(Object.isFrozen(installationAnchor), "The first valid identity anchor must be immutable.");
      return capture(stateOptions, installationAnchor);
    });
    assert.equal(attempts, 1);
    assert.equal(unchanged.retries, 0);
    assert.doesNotThrow(() => unchanged.value.assertUnchanged());
    assert.equal(fs.readFileSync(installationFile, "utf8"), installationId);
    cases++;

    // A race in the alias scan must discard the entire first capture and repeat it.
    stateOptions = options();
    attempts = 0;
    let scans = 0;
    let firstAnchor;
    fs.opendirSync = (...args) => {
      const directory = originalOpenDirectory(...args);
      if (args[0] === repositoryRoot && ++scans === 1) touchInstallation();
      return directory;
    };
    let recovered;
    try {
      recovered = await withStableRuntimeInstallation(stateOptions, installationAnchor => {
        attempts++;
        if (!firstAnchor) firstAnchor = installationAnchor;
        else assert.strictEqual(installationAnchor, firstAnchor, "Recovery must retain the original identity anchor.");
        return capture(stateOptions, installationAnchor);
      });
    } finally { fs.opendirSync = originalOpenDirectory; }
    assert.equal(attempts, 2);
    assert.equal(recovered.retries, 1);
    assert(scans >= 2, "Recovery must perform a complete new repository alias scan.");
    assert.doesNotThrow(() => recovered.value.assertUnchanged());
    assert.equal(fs.readFileSync(installationFile, "utf8"), installationId);
    cases++;

    // Model a metadata-only update during contained startup after the initial scan.
    stateOptions = options();
    attempts = 0;
    const startupRecovered = await withStableRuntimeInstallation(stateOptions, installationAnchor => {
      attempts++;
      const state = capture(stateOptions, installationAnchor);
      if (attempts === 1) touchInstallation();
      state.assertUnchanged();
      return state;
    });
    assert.equal(attempts, 2);
    assert.equal(startupRecovered.retries, 1);
    assert.doesNotThrow(() => startupRecovered.value.assertUnchanged());
    cases++;

    stateOptions = options();
    attempts = 0;
    await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
      attempts++;
      const state = capture(stateOptions, installationAnchor);
      touchInstallation();
      state.assertUnchanged();
      assert.fail("An unstable attempt must not return a usable boundary.");
    }), timestampFailure);
    assert.equal(attempts, 2, "Continuous churn must exhaust one retry, not keep restarting.");
    cases++;

    // A stable capture after an identity swap must not adopt that swap as its baseline.
    for (const [name, mutate] of [
      ["changed UUID", () => fs.writeFileSync(installationFile, crypto.randomUUID())],
      ["replacement inode with identical UUID", replaceInstallation],
    ]) {
      resetInstallation();
      stateOptions = options();
      attempts = 0;
      await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
        attempts++;
        mutate();
        return capture(stateOptions, installationAnchor);
      }), error => {
        assert.notEqual(error.metadataOnly, true, `${name} must not be classified as timestamp-only drift.`);
        return assertSafeDiagnostic(error);
      });
      assert.equal(attempts, 1, `${name} must block without retry.`);
      cases++;
    }

    // A timestamp error does not authorize a different identity between attempts.
    for (const [name, mutate] of [
      ["changed UUID between attempts", () => fs.writeFileSync(installationFile, crypto.randomUUID())],
      ["replacement inode between attempts", replaceInstallation],
    ]) {
      resetInstallation();
      stateOptions = options();
      attempts = 0;
      await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
        attempts++;
        const state = capture(stateOptions, installationAnchor);
        touchInstallation();
        try { state.assertUnchanged(); }
        finally { mutate(); }
      }), error => {
        assert.notEqual(error.metadataOnly, true, `${name} must invalidate the original anchor.`);
        return assertSafeDiagnostic(error);
      });
      assert.equal(attempts, 1, `${name} must be detected before starting another setup attempt.`);
      cases++;
    }

    const alias = path.join(root, "runtime-alias");
    for (const [name, mutate] of [
      ["unsafe mode", () => fs.chmodSync(installationFile, 0o600)],
      ["additional hardlink", () => fs.linkSync(installationFile, alias)],
      ["symlink replacement", () => { fs.renameSync(installationFile, alias); fs.symlinkSync(alias, installationFile); }],
      ["missing runtime file", () => fs.unlinkSync(installationFile)],
    ]) {
      resetInstallation();
      stateOptions = options();
      attempts = 0;
      try {
        await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
          attempts++;
          mutate();
          return capture(stateOptions, installationAnchor);
        }), assertSafeDiagnostic);
        assert.equal(attempts, 1, `${name} must block without retry.`);
      } finally { fs.rmSync(alias, { force: true }); }
      cases++;
    }

    for (const value of ["", "not-a-uuid"]) {
      resetInstallation();
      fs.writeFileSync(installationFile, value);
      attempts = 0;
      await assert.rejects(() => withStableRuntimeInstallation(options(), () => { attempts++; }), assertSafeDiagnostic);
      assert.equal(attempts, 0, "Invalid state must block before setup can initialize or repair it.");
      assert.equal(fs.readFileSync(installationFile, "utf8"), value, "Recovery must never repair an invalid runtime identifier.");
      cases++;
    }

    resetInstallation();
    for (const error of [
      new Error("Codex operational installation_id changed during review; the result cannot approve the task."),
      Object.assign(new Error("timestamp-only drift"), { code: "CODEX_RUNTIME_INSTALLATION_CHANGED", metadataOnly: true, changedFields: ["mtime_ms"] }),
      new Error("Codex policy files changed during review; the result cannot approve the task."),
    ]) {
      attempts = 0;
      await assert.rejects(() => withStableRuntimeInstallation(options(), () => {
        attempts++;
        touchInstallation();
        throw error;
      }), observed => observed === error);
      assert.equal(attempts, 1, "An error message or caller-supplied retry claim must not authorize recovery.");
      cases++;
    }

    stateOptions = options();
    attempts = 0;
    const ignoredDirectory = path.join(repositoryRoot, "node_modules");
    fs.mkdirSync(ignoredDirectory);
    fs.symlinkSync(installationFile, path.join(ignoredDirectory, "runtime-alias"));
    try {
      await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
        attempts++;
        return capture(stateOptions, installationAnchor);
      }), /repository symlink/i);
      assert.equal(attempts, 1, "Recovery must not retry or skip a prohibited repository alias.");
    } finally { fs.rmSync(ignoredDirectory, { recursive: true, force: true }); }
    cases++;

    stateOptions = options();
    attempts = 0;
    let racedRead = false;
    try {
      await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
        attempts++;
        const state = capture(stateOptions, installationAnchor);
        fs.readSync = (...args) => {
          const count = originalRead(...args);
          const stat = fs.fstatSync(args[0]);
          if (!racedRead && stat.dev === installationAnchor.dev && stat.ino === installationAnchor.ino) {
            racedRead = true;
            touchInstallation();
          }
          return count;
        };
        try { state.assertUnchanged(); }
        finally { fs.readSync = originalRead; }
      }), error => {
        assert.notEqual(error.metadataOnly, true, "An unstable read is not evidence of timestamp-only drift.");
        return assertSafeDiagnostic(error);
      });
    } finally { fs.readSync = originalRead; }
    assert.equal(racedRead, true);
    assert.equal(attempts, 1, "Read races must remain blocked without automatic recovery.");
    cases++;

    stateOptions = options();
    attempts = 0;
    try {
      await assert.rejects(() => withStableRuntimeInstallation(stateOptions, installationAnchor => {
        attempts++;
        const state = capture(stateOptions, installationAnchor);
        touchInstallation();
        try { state.assertUnchanged(); }
        finally { Date.now = () => stateOptions.deadline; }
      }), /timeout|timed out|deadline|expired/i);
      assert.equal(attempts, 1, "Recovery must not refresh the shared deadline or start after it expires.");
    } finally { Date.now = originalNow; }
    cases++;

    attempts = 0;
    await assert.rejects(() => withStableRuntimeInstallation({ ...options(), deadline: Date.now() - 1 }, () => { attempts++; }), /timeout|timed out|deadline|expired/i);
    assert.equal(attempts, 0);
    cases++;

    // Once setup returns, later drift must invalidate the accepted boundary directly.
    stateOptions = options();
    attempts = 0;
    const prepared = await withStableRuntimeInstallation(stateOptions, installationAnchor => {
      attempts++;
      return capture(stateOptions, installationAnchor);
    });
    touchInstallation();
    assert.throws(() => prepared.value.assertUnchanged(), timestampFailure);
    assert.equal(attempts, 1, "A runtime assertion after setup must never start recovery or inference again.");
    assert.equal(prepared.retries, 0);
    assert.equal(fs.readFileSync(policyFile, "utf8"), policyText, "Recovery must preserve policy files.");
    assert.equal(fs.readFileSync(installationFile, "utf8"), installationId, "Metadata recovery must preserve the runtime UUID.");
    cases++;

    console.log(`Runtime installation stability: PASS (${cases} cases; one bounded setup retry, anchored identity, strict later checks).`);
    console.log("Native Codex/sandbox enforcement is covered separately; this portable suite makes no native acceptance claim.");
  } finally {
    Date.now = originalNow;
    fs.opendirSync = originalOpenDirectory;
    fs.readSync = originalRead;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
