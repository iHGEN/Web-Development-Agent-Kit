# Incremental workflow benchmark

The comparison uses main at `5c01e3478f4440a8a06cbbb1bf3b84217ea1f6c3` (1.9.0) and the incremental workflow. Both runs changed one Boolean on a feature branch, protected scope, ran an actual npm assertion, recorded acceptance, passed the same independent reviewer protocol with a simulated provider and reached DONE. No network model, personal account or live PR was used in the benchmark.

## Small fix

| Metric | 1.9.0 | Incremental | Reduction |
|---|---:|---:|---:|
| Median wall time | 9.702 s | 6.026 s | 37.9% |
| Git process starts | 427 | 165 | 61.4% |
| Top-level workflow commands | 11 | 9 | 18.2% |
| Median tokens in CLI responses | 7,680.5 | 415.5 | 94.6% |
| Codex managed instruction block | 2,525 tokens | 2,165 tokens | 14.3% |

Four interleaved runs per version on a shared Linux machine, Node 24.24.0, Git 2.56.1. Times in milliseconds were 10,227 / 9,904 / 9,499 / 8,567 before and 6,378 / 5,752 / 6,142 / 5,910 after. Each pair reversed the previous order. A separate Git Trace2 run per version counted process starts. Test suites also ran on the machine. Real times vary with load, filesystem, branch size and provider latency.

The updated path uses `prepare-small` and `--compact`. The control uses separate registration and full output. Token counts are the sum of individually encoded stdout messages available to the calling agent, using tiktoken 0.14.0 with o200k_base. The managed block is measured separately with `rolesMarkdown("Codex")`. Timestamps and hashes cause small variations. These measurements exclude model reasoning, generated answers, provider context, caching and billing. They cannot be converted into a percentage of a subscription.

## Recovery after a blocked check

The offline feedback fixtures in each version run real Node tests. Instrumenting the simulated worker callback counted the prompt strings passed into it, after the initial review. Both fixtures start from a supplied initial report. Counts exclude the shared initial review, Codex CLI preamble, project reads and actual model outputs.

| Scenario | Worker starts before / after | Worker prompt tokens before / after |
|---|---:|---:|
| Failed assertion repaired | 6 / 5 | 4,326 / 3,188 |
| Test passed, unsupported reporter | 6 / 4 | 3,299 / 1,887 |
| Missing execution events | 6 / 4 | 2,761 / 1,718 |

In the reporter case, the new sequence is fix, verify, verify, review. Including the initial review, that is five sessions instead of seven. A persistent same-tree failure stopped after four worker starts instead of nine, without publishing.

## Reproduce

From the updated checkout with a clean baseline checkout located at ../baseline, run the following commands in alternating order. Add `--trace` separately to count Git starts. The benchmark never calls a live model. It only writes disposable test projects.

```sh
node scripts/benchmark-incremental.mjs ../baseline
node scripts/benchmark-incremental.mjs . --compact
node tests/changes-autofix-feedback-smoke.mjs
```

For token counting, add `--text` to either benchmark command. The emitted JSON includes a receipts array. An optional offline counter, with tiktoken and its encoding already installed, can consume that JSON on stdin.

```python
import json
import sys
import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
run = json.load(sys.stdin)
print(sum(len(encoding.encode_ordinary(message)) for message in run["receipts"]))
```

For the worker measurements, apply that same count to the prompt field of each entry in the fixture's local prompts array, grouped by scenario. Keep diagnostics private. The shipped Web Kit runtime requires Node only.
