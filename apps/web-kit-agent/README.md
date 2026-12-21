# Web Kit Agent 0.1.0

A small Rust background process for local Codex desktop chats. You choose the folders once per run. Only Git roots with an enabled Web Kit installation qualify. The existing Web Kit CLI and ChatGPT workflows need no changes.

## Start

1. Open your local projects in Codex. Use the same account, local Codex home and Git worktree paths as the desktop app. Git and a compatible Codex executable must be available. Each selected repository needs at least one commit. Web Kit 1.9.0 was tested.
2. Extract the ZIP outside the repositories. Open a terminal in the folder for your computer under `bin`. Choose `macOS-arm64` for Apple Silicon, `macOS-x64` for Intel, `Windows-x64` for Windows or `Linux-x64` for Linux.
3. Substitute your absolute project paths in the matching command. For only one project, supply one path. Select trusted projects only. Automatic mode submits a real model request using the existing provider and can edit files.

### macOS or Linux

```sh
./web-kit-agent start "/absolute/path/GameHub A" "/absolute/path/GameHub B"
./web-kit-agent status
```

### Windows PowerShell

```powershell
.\web-kit-agent.exe start "C:\Projects\GameHub A" "C:\Projects\GameHub B"
.\web-kit-agent.exe status
```

4. Work normally in Codex. Only turns started after activation qualify. You can close the terminal after startup. Run `web-kit-agent status` using the same executable to see usage, last action, handoff link and local storage paths. Run `web-kit-agent stop` to stop watching after pending work finishes. The prototype installs no login item or system service.

The Mac executables have ad hoc signatures and no Developer ID notarization. The Windows build is unsigned. If local policy blocks these builds, build from the included Rust source. Point `WEB_KIT_CODEX_BIN` at the absolute path of a compatible native Codex binary if discovery fails.

## Controls

| Option | Effect |
| --- | --- |
| `start --preview` | Track eligible chats and show readiness. Save no checkpoints and submit no prompts. |
| `start --no-open` | Continue automatically but skip the request to display the new chat. Useful when another window has focus. |
| `watch` | Run in the foreground for troubleshooting. Takes the same flags and paths as start. |
| `status` | Report each project's last observed usage or rollover. Stopped processes show the last saved state. |
| `stop` | Stop watching. Wait for the current submission to finish before restarting. |

Stop and restart to change the selected roots or mode. A restart does not replay a turn from the previous run. If you use preview first, send another message after enabling automatic mode.

## How the 50% handoff works

- A shared Codex App Server connection lists persistent, local, non-archived desktop threads for each exact selected directory. The monitor reads matching local JSONL history every two seconds when it changes. It does not take control of the original conversation.
- The first observed model call at or above half the reported context window qualifies. The estimate uses the latest call's total tokens, never lifetime cumulative usage. The displayed value can differ from the Codex UI. A crossing is remembered during the turn. The helper waits for completion and a stable poll before acting. It never interrupts a running tool.
- The helper rechecks the Web Kit installation, Git checkout and source turn. It stores one local JSON checkpoint for that project, thread and turn. It captures the first request observed since activation, latest request, final answer, model, provider, branch, commit and a bounded list of changed paths. It omits most conversation history, file contents and tool output. Long messages are truncated.
- It creates a fresh persistent thread in the same directory, starts a turn with the checkpoint and waits for completion. Then it asks the OS to open the new thread using a Codex deep link. The old thread is preserved. Desktop focus and sidebar behavior depend on the installed app. No keystrokes or clipboard automation are used.
- A generated first turn cannot trigger another immediate rollover. A later user turn can qualify. The helper treats a final response ending with `WEB_KIT_DONE`, `WEB_KIT_STOP` or `WEB_KIT_BLOCKED` as checkpoint only. Otherwise it asks the new chat to verify whether work remains. Any completed qualifying turn without a marker can consume another request.
- The helper uses read-only access for plan and read-only sessions. File work uses workspace-write at most, with no extra writable roots or shell network access requested. Approval prompts are declined. User-configured external tools can have their own permissions. Use trusted tool configurations. A successful handoff records completion of the submitted turn. Verify the coding result separately.

## Isolation and recovery

Checks include the root `.agent-kit.json` identity, enable flags and six installed runtime files. A parent install never enables a nested project. Overlapping selected roots are rejected. Missing markers, changed branches or commits, active native supervisors and conflicting simultaneous turns in the same checkout can pause the helper. After committing, restart to accept the new Git state. Avoid editing the source checkout concurrently during handoff.

Checkpoints and logs are stored under `.web-kit-agent` in your user home. These private local files can contain sensitive task text and paths. They remain until you remove them. The selected model provider receives the checkpoint. Keep the folder out of shared repositories. If a receipt says `needs_review`, inspect it and the original thread before continuing manually. The helper avoids repeating a submission with an uncertain outcome. A submitted turn can run for up to one hour.

The history parser depends on the installed Codex version and available local thread metadata. Unknown formats, missing usage, unsupported origins, unreadable files, histories above 128 MiB and projects with over 250 matching threads can prevent automatic continuation. Cloud-only and remote projects are outside this prototype. Using the latest source from a selected repository is not a replacement for its local Web Kit install.

## Live desktop acceptance check

Use two disposable Git projects with Web Kit installed. Start the agent for both after opening their local Codex chats. Give B a short task, then leave it open. Work in A until the reported usage first reaches 50%. Let that turn finish. Check for one checkpoint and one fresh thread containing A's instructions, then compare B's messages and Git status with the baseline. If the desktop does not navigate, check the link printed by status. A third folder without Web Kit must be skipped even if passed to start. This last visual desktop check requires an installed, signed-in Codex app.

## Reproduce the automated checks

From the ZIP, change to `source/apps/web-kit-agent`. Rust 1.90 or later is required to build. The included installer snapshot in `source` supports the disposable project tests. Node 24, Git and Codex App Server are needed for those tests. The commands below use a POSIX shell.

```sh
cargo build --release --locked
cargo test --locked
cargo clippy --all-targets --locked -- -D warnings
node tests/integration.mjs ./target/release/web-kit-agent
WK_EDIT=mcp node tests/integration.mjs ./target/release/web-kit-agent
```

The integration suite runs real local App Server processes with a desktop-protocol test client, synthetic usage and a loopback model in a temporary home. The MCP variant adds exactly one fixture-only tool for the scoring regression. Use `WK_EDIT=native` to try the built-in patch handler on a host with a working Codex workspace sandbox. No fixture tool is registered by the Rust executable. The ZIP includes the release test logs and a status capture in `validation`.
