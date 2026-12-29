# Reviewing a fix across six stacked PRs

Two independent AI reviewers per approach inspected the same six local Git branches. Each branch had three features, including a parent with three subfeatures. Each fix changed one file. A full review received all five source files and the diff from the immediate parent branch. A focused review received only the revision diff and the resulting source for the changed feature and its downstream consumers.

The focused reviewers read **54.8% fewer visible tokens** across the review inputs and responses. Both approaches identified the three defective revisions and accepted the three correct ones in both trials. The timing difference was smaller than the variation between trials.

| Mean per six-PR batch | Full | Focused |
| --- | ---: | ---: |
| Source files supplied | 30 | 15 |
| Input text tokens | 3,833 | 1,621 |
| Response text tokens | 222.5 | 212 |
| Total visible tokens | 4,055.5 | 1,833 |
| Review time | 7.315 s | 7.203 s |
| Correct verdicts | 6/6 | 6/6 |

## What the reviewers caught

- Shipping rounded fractional kilograms too early. A package weighing 1.0001 kg was charged for one kilogram instead of two.
- The seat display treated index zero as false. The fix was upstream of the faulty badge, with another function between them. Both reviews followed the chain to the display.
- The reports scheduler skipped a run when the start and inclusive cutoff were equal.

The booking, shopping cart and ranking revisions passed. The fixture independently ran three behavioral probes per PR at both the original and revised commits. Reviewers received neither the probes nor their expected results.

## Measurements and limits

Each trial used a new live reviewer without earlier conversation history. Each received one batch of six prompts and returned six short verdicts. We alternated the order to reduce ordering effects.

| Order | Scope | Time | Input | Output | Total |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | Full | 7.630 s | 3,833 | 224 | 4,057 |
| 2 | Focused | 6.915 s | 1,621 | 205 | 1,826 |
| 3 | Focused | 7.491 s | 1,621 | 219 | 1,840 |
| 4 | Full | 7.000 s | 3,833 | 221 | 4,054 |

Elapsed time uses a monotonic clock from handing the review text to each reviewer through submission of its verdicts. It excludes agent startup, branch creation, testing and the rest of Web Kit. The trials measure review scope with real AI on synthetic code. They do not measure a full development session, six separately launched GitHub reviews or production defect detection.

Text counts use `tiktoken` 0.14.0 with `o200k_base` on the exact review packets and returned verdicts. The signed-in CLI could not initialize in the read-only runtime home, so these trials used independent workspace AI reviewers. Provider counters were unavailable. These counts exclude orchestration, system messages, hidden reasoning and cache effects. No inference about Pro usage or billing follows from the percentage.

## Reproduce on an authenticated Codex CLI

`node scripts/benchmark-feature-review.mjs --packets` builds the Git fixture and prints the paired inputs without starting AI. The commands below use live sessions and can consume account usage. They send only the generated fixture.

```sh
# One full batch and one focused batch
node scripts/benchmark-feature-review.mjs --live

# Alternatively, four fresh batches in the order shown above
node scripts/benchmark-feature-review.mjs --live --repeat 2
```

The CLI measures process wall time including startup, scores each verdict and reads input, output and cached input from the provider's completed turn. Cached input is already included in input. Unreported values stay null. Results from a local CLI include different overhead from the workspace measurements above.
