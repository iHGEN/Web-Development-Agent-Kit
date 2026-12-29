# Six stacked PRs with two defects each

This offline comparison measures the repeated full-review pattern against a queue of focused checks. The control uses [the earlier PR 36 commit](https://github.com/iHGEN/Web-Development-Agent-Kit/commit/84640a781111ff23cb5b588dc81800a4c04c5a96). It models a worker requesting a fresh review after every fix. The earlier command also allowed a worker to batch fixes manually.

## Results

One paired run on Linux with Node 24.24.0. All six tasks reached `DONE` in each run. Both runs made the same edits, used the same assertions, recorded the same three successful npm checks per task, and required an independent approval on the final source.

| Metric across six PRs | Repeated full review | Incremental | Change |
| --- | ---: | ---: | ---: |
| Full reviewer sessions | 18 | 12 | 33.3% fewer |
| Executed npm checks | 18 | 18 | same |
| Task work, including checks and review | 86.892 s | 71.405 s | 17.8% less |
| Six parent-first selections | 0.000 s | 6.110 s | added |
| Final stack validation | 0.000 s | 2.490 s | added |
| Total timed work | 86.892 s | 80.005 s | 7.9% less |
| Reviewer input tokens | 41,452 | 29,181 | 29.6% fewer |
| Reviewer output tokens | 7,296 | 4,890 | 33.0% fewer |
| Reviewer total | 48,748 | 34,071 | 30.1% fewer |
| CLI receipts including scheduling | 4,324 | 5,839 | 35.0% more |
| All captured text tokens | 53,072 | 39,910 | 24.8% fewer |

Each PR avoided one intermediate full review. The new CLI spends extra text on the next finding, guidance, and stack status. Selecting each PR and validating the finished stack took 8.600 seconds in total. Those calls verify previously approved parents locally without launching a model.

## What the benchmark measures

- The harness creates six Git branches in separate worktrees, adding one at a time on the previous fixed tip. The first compares against main. Each other branch compares against its immediate parent. Each comparison must contain exactly the two expected source files. The separate stack smoke test creates all six worktrees upfront and covers stale parents, altered receipts and incorrect branch or scope selection.
- An offline provider reads the source and reports both missing range checks in the initial pass. The control repeats a full review after fixing the lower bound. The new path checks each bound by finding ID and waits for both fixes before the final review. Both refresh the lower-bound test after the second source edit. The scheduler must choose each successive task and finally return `COMPLETE` for all six.
- Time runs from task registration through final validation. It includes local Git commits, review subprocesses and checks. It excludes repository and worktree creation, benchmark assertions after completion, network and model latency. The incremental run came first. Timing varies with process startup and host load.
- The tokenizer counts the captured reviewer prompt, JSON context, patch, inspected fixture source, simulated reports and CLI output. Paths are normalized. Counts exclude worker reasoning, model-side overhead, caching, other tool calls and subscription billing. The fixture uses local branches and a deterministic reviewer. It cannot predict the percentage of a Pro allowance saved or how many findings a live reviewer will discover.

## Reproduce

Run from a checkout containing this benchmark. Use an unused directory for each capture. Web Kit itself needs no Python dependency. Only the optional token count uses Python with `tiktoken` 0.14.0 and the `o200k_base` encoding.

```sh
git worktree add --detach ../before-stack 84640a781111ff23cb5b588dc81800a4c04c5a96
node scripts/benchmark-review-stack.mjs --arm after --schedule --output-dir ../stack-capture
node scripts/benchmark-review-stack.mjs --arm before --before ../before-stack --output-dir ../stack-capture
npm run test:review-stack
```

For the full time add `elapsed_ms`, `selection_ms` and `stack_validation_ms` (zero when absent). To count messages separately, run the following in Python from the same repository root.

```python
from pathlib import Path
import json
import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
for arm in ("before", "after"):
    counts = {}
    for file in Path("../stack-capture", arm).glob("*.jsonl"):
        counts[file.stem] = sum(
            len(encoding.encode_ordinary(json.loads(line)))
            for line in file.read_text(encoding="utf-8").splitlines()
        )
    print(arm, counts, sum(counts.values()))
```
