# Web Kit Agent 0.2.2

## Set it up once

Extract the installer ZIP for your computer. Open **Install Web Kit Agent** and approve the installation. On macOS the same app supports Apple Silicon and Intel. On Windows choose Yes. On Linux choose Install and start.

If you installed a previous build, open the new installer and select **Update**. Check that the running agent reports version 0.2.2. The installer starts the Rust agent now and at sign-in for your account. It requires no terminal commands or project paths. Reopen the same installer for status or removal. Keep a copy of it. Uninstalling preserves local checkpoints. If you ran the old manual prototype, close it before setup or sign out and back in. There is no separate editor or Electron runtime.

| Computer | Startup mechanism | Build status |
| --- | --- | --- |
| macOS | Per-user LaunchAgent | Universal binary, ad hoc signed, no Developer ID notarization |
| Windows x64 | Per-user Startup folder, hidden console | Unsigned GUI executable |
| Linux x64 | XDG desktop autostart | Requires GTK 3 and a desktop environment |

Your operating system may require approval or block an unsigned or unnotarized installer. Follow your device policy. On Linux you may need to allow execution in the file manager's Properties panel.

## Daily use

Open Codex and work as usual. Automatic mode covers every eligible local Web Kit project, including new ones opened later. Only use it with projects and tool configurations you trust. Continuing can use model credits and change files.

1. The agent looks for active local folders reported by Codex and recent desktop chat activity. It reads the optional active-workspace list, never scans your drives, and discards thread-list previews. The active folder hint varies by desktop version. A blank project may first appear when Codex records the first message.
2. An exact root must have an enabled Web Kit installation. The agent checks the marker and six runtime files. A parent install does not enroll a child folder. A plain folder with Web Kit or a repository without commits qualifies. Git is required for Git worktrees. The helper never installs the kit or initializes a repository.
3. Only fresh turns started after monitoring begins qualify. Opening a folder or restoring an old high-usage chat cannot directly submit a request. Local Codex desktop threads qualify, along with later user turns in continuations created by this agent. Forks, subagents, automation, CLI-origin threads and cloud-only work are excluded. A conversation's original client can differ from the client that resumed it.
4. At or above 50% of the reported context window, the agent waits for the current turn to finish and the history to stabilize. Each project is independent. It stores one checkpoint for that source turn, creates a new persistent thread in its directory and submits the checkpoint. Once the new turn finishes, it asks the operating system to display the new chat in Codex. The original conversation stays intact. Other projects remain available. In a Git repository with commits, the source thread’s recorded branch and commit must match the current checkout before a handoff. Missing or conflicting Git metadata pauses automatic continuation.
5. The agent declines additional permissions and never takes over a pending approval. A final response ending with WEB_KIT_DONE, WEB_KIT_BLOCKED or WEB_KIT_STOP saves a checkpoint only. Otherwise, a completed qualifying turn can trigger a separate request to verify what remains. The generated first turn cannot trigger a chain of automatic submissions.

## Continuing an existing conversation

Start a new local Codex chat for automatic rollover. A fresh chat needs no special prompt. When a conversation predates monitoring or includes turns the agent missed during a restart, earlier instructions may be missing. At the threshold, the agent saves only a checkpoint. It does not send an ambiguous follow-up such as “Continue” without those instructions.

To start independent work in that same chat, put `WEB_KIT_NEW_TASK` on the first line of a new user message and write the complete new request, including its constraints, on the next lines. This explicitly starts a separate task and discards the earlier request list for rollover. It does not carry parent instructions into the new task.

## Worktree checks

Before submitting a Git handoff, the agent compares the branch, commit, staged object IDs and contents of changed files, including untracked files. A change during setup cancels the submission. The comparison remains local. The fingerprint and file contents are never included in the checkpoint. If a reliable baseline cannot be obtained, the agent saves only a checkpoint. This includes unresolved conflicts, dirty submodules and changes exceeding 4,096 paths, 2 MiB of status output or 128 MiB of dirty file content. The comparison excludes Git-ignored files and does not apply to folders outside Git.

## What is saved

The local `.web-kit-agent` folder under your user home contains checkpoints, log files and status. A checkpoint holds the ordered user messages observed since monitoring began in that checkout, bounded previews of the first and last messages, the latest reply, usage, project directory, model, provider, source identifiers and available Git metadata. The list can include sensitive messages. When the user sends a fresh request in a linked chat, the agent carries forward the verified parent requests. Ordinary idle time does not discard these instructions. Earlier assistant replies and tool output are omitted.

If instructions cannot be represented completely, exceed 16 KiB or exceed 128 messages, the agent saves a checkpoint without submitting it. The test helper’s explicitly ignored numeric padding is omitted. A previous-version link or an earlier monitoring session cannot supply verified parent instructions for automatic forwarding. Start a fresh local chat and restate the task and its constraints when necessary. The selected provider receives the handoff. The files may contain sensitive text and remain until you delete them.

## If a project is missing

- Use a signed-in local Codex desktop app with recorded history. The agent needs a compatible Codex executable and the same local Codex home. It retries while Codex is unavailable. On macOS it first looks inside Codex.app. Custom app locations or nonstandard homes may need configuration.
- Open the exact project root in Codex. Web Kit 1.9.0 was tested. The agent skips missing, disabled, incomplete or linked installations. Recent projects can leave the status list when idle. They return on new activity.
- A native CLI supervisor, overlapping active roots, multiple simultaneous qualifying chats in one worktree, changes of branch or commit, and unavailable usage data can defer or suppress a handoff. After switching branches or commits, start a fresh local chat on the intended checkout. No repository configuration is rewritten.
- A completed turn and a visible desktop window are separate outcomes. When a link handler fails or times out, the agent saves the failure and the URL. Reopen the Mac installer and choose **Open Chat** to retry the pending link. The retry only opens the existing thread. It never repeats the model request. The original receipt keeps the automatic navigation result. A successful dispatch still requires visual confirmation.
- If a receipt says needs_review, inspect it before continuing manually. The agent avoids automatically replaying uncertain submissions. A submitted turn can run for up to an hour. Continued means the new turn completed. Verify the task result separately.
- This prototype depends on Codex's local index and evolving history format. Large histories above 128 MiB, more than 1,000 matching recent chats, unavailable files and changed formats can prevent detection. Usage is based on the latest model call and may differ from the desktop indicator. There is no keyboard, clipboard or mouse automation.

## Development and tests

For the integration tests, place the included `apps/web-kit-agent` directory in a local copy of the Web Development Agent Kit 1.9.0 source tree. Its installer creates the temporary fixtures. Build from `apps/web-kit-agent` with Rust 1.90 or later. The tests use Git, Node 24 and Codex App Server. The commands below are for developers only.

```sh
cargo build --release --locked
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
node tests/login.mjs ./target/release/web-kit-agent
node tests/discovery.mjs ./target/release/web-kit-agent
node tests/integration.mjs ./target/release/web-kit-agent
node tests/handoff-scope.mjs ./target/release/web-kit-agent
node tests/restart.mjs ./target/release/web-kit-agent
# POSIX only
node tests/worktree.mjs ./target/release/web-kit-agent
```

The three installer build scripts live in `packaging`. The Mac builder accepts the two Mac payloads in arm64 and x64 order followed by the output directory. It requires Python 3 and rcodesign. The Windows and Linux builders accept their matching payload followed by the output directory.

For diagnostics, the optional executable supports start, auto, watch, status and stop. Use pending-link to see the most recent failed desktop link. Use open-link THREAD_ID to retry that saved destination. Start with no arguments detaches in discovery mode. Auto stays in the foreground for login services. Supplying explicit paths to start or watch selects only those roots. An invalid explicit list never enables global discovery. Preview mode uses --preview to disable submission and checkpoints. Use --no-open to skip the desktop navigation request.

## Validation limits

The release test uses a real Codex App Server with a desktop-protocol test client, controlled token counts and a loopback model inside disposable local homes. A fixture-only MCP tool can correct one scoring function. It is never installed by the agent. The active folder hint and launch services were simulated. The signed-in graphical Codex app, real provider behavior, macOS and Windows execution and actual sign-in on a personal computer were not verified here.
