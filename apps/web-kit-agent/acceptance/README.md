# Two-project acceptance test

The Mac application requires Web Kit Agent 0.2.2. It creates two isolated Web Kit projects, opens their initial local composers through desktop links, then observes the unmodified installed agent. It does not call thread/start or turn/start. Initial messages and optional synthetic context samples are sent by the user in the desktop client. Only Web Kit Agent submits the continuation. Read START-HERE.txt for the test flow and limits.

The automatic verdict is based on the persisted original turn, its reported usage, the checkpoint JSON, a new persistent thread in the same project, exact submitted checkpoint content, final answer marker, open request and B's baseline fingerprints. It is followed by a human display check and another control comparison. The backend check is distinct from a visual check. A successful backend test alone never yields PASS.

## Build and validate

This example lives under apps/web-kit-agent in the Web Development Agent Kit 1.9.0 source checkout. The fixture generator uses the repository's actual install and doctor commands in a disposable directory. The web-kit-agent binary does not include the example. The installed agent handles submission. The checker compares the recorded history boundary against the test and confirms the received prompt independently.

Run the following from apps/web-kit-agent on Linux for the scripted regression suite. It uses real Codex App Server processes, a local loopback model, a test client carrying desktop metadata and a recording desktop URL handler. No graphical session or live provider is exercised. The second test adjusts the trust record only in the fixture's temporary Codex home.

```sh
cargo build --release --locked
cargo build --release --locked --example web-kit-acceptance
cargo test --locked --example web-kit-acceptance
node acceptance/fixtures/build.mjs ./target/rollover-resources
node acceptance/tests/verify.mjs ./target/release/examples/web-kit-acceptance ./target/release/web-kit-agent ./target/rollover-resources/template
WK_QUICK_TEST=1 node acceptance/tests/verify.mjs ./target/release/examples/web-kit-acceptance ./target/release/web-kit-agent ./target/rollover-resources/template
```

To assemble the Mac app, build the same release example for aarch64-apple-darwin and x86_64-apple-darwin. Use the two example executables in that order as the first two arguments to acceptance/packaging/build.sh. The last arguments are the resources directory containing template and an empty output directory. Python 3 and rcodesign are required. Verify the extracted app with acceptance/packaging/verify.py and the original resources directory. The generated signature is ad hoc and provides no Developer ID identification or notarization.
