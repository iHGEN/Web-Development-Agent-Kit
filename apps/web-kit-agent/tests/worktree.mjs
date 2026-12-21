// POSIX launch gate, disposable Git projects, real App Server and loopback model.
// Hold the child until the user edits an already-dirty file in the same project.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './server.mjs'
import { makeProject } from './projects.mjs'

const bin = resolve(process.argv[2] ?? 'target/debug/web-kit-agent')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wk-dirty-check-')))
const model = await fixture(join(dir, 'private'))
const state = join(model.env.HOME, '.web-kit-agent')
const launcher = join(dir, 'gate')
const env = { ...model.env, WEB_KIT_CODEX_BIN: launcher }
const run = (...args) => execFileSync(bin, args, { cwd: dir, env, encoding: 'utf8', timeout: 15000 })
const until = async (condition) => {
  const deadline = Date.now() + 30000
  while (!condition()) {
    if (Date.now() > deadline)
      throw new Error(run('status') + '\n' + readFileSync(join(state, 'agent.log'), 'utf8'))
    await wait(100)
  }
}
const record = (turn) => {
  const base = join(state, 'checkpoints')
  if (!existsSync(base)) return
  const file = readdirSync(base, { recursive: true }).find((path) =>
    path.endsWith('-' + turn.id + '.json'),
  )
  if (file) return JSON.parse(readFileSync(join(base, file)))
}
try {
  const changed = makeProject(join(dir, 'Changed'))
  const stable = makeProject(join(dir, 'Stable'))
  const large = makeProject(join(dir, 'Large'))
  const [a, b, c] = await Promise.all(
    [changed, stable, large].map((cwd) => model.start(cwd, 'workspace-write')),
  )
  writeFileSync(
    launcher,
    `#!/bin/sh
set -eu
case "$PWD" in
  */Changed)
    : > "$HOME/started"
    n=0
    until test -f "$HOME/release"; do
      n=$((n+1))
      if test "$n" -gt 120; then exit 2; fi
      sleep 0.05
    done
  ;;
esac
exec codex "$@"
`,
    { mode: 0o700 },
  )
  const file = join(changed, 'score.mjs')
  const status = () =>
    execFileSync('git', ['status', '--porcelain=v1'], { cwd: changed, env, encoding: 'utf8' })
  writeFileSync(file, 'const userEdit = 1\n')
  writeFileSync(join(stable, 'score.mjs'), 'const userEdit = 1\n')
  const notes = join(large, 'notes')
  writeFileSync(notes, '')
  truncateSync(notes, 128 * 1024 * 1024 + 1)
  const before = status()
  run('start', '--no-open')
  await until(() => run('status').includes('listening'))
  const changedTurn = await model.turn(a.id, 'Review my first edit', 4750)
  const stableTurn = await model.turn(b.id, 'Review the stable project', 4750)
  const largeTurn = await model.turn(c.id, 'Review my notes', 4750)
  await until(() => existsSync(join(env.HOME, 'started')))
  assert.equal(record(changedTurn)?.status, 'saved')
  writeFileSync(file, 'const userEdit = 2\n')
  assert.equal(status(), before)
  writeFileSync(join(env.HOME, 'release'), '')
  await until(() =>
    [changedTurn, stableTurn, largeTurn].every((t) =>
      ['continued', 'checkpoint_only', 'needs_review'].includes(record(t)?.status),
    ),
  )
  assert.equal(record(changedTurn).status, 'needs_review')
  assert.match(record(changedTurn).error, /worktree changed/i)
  assert.equal(readFileSync(file, 'utf8'), 'const userEdit = 2\n')
  assert.equal(record(largeTurn).status, 'checkpoint_only')
  assert.equal(record(stableTurn).status, 'continued')
  assert.equal(model.calls.length, 4)
  assert.ok(model.calls.at(-1).includes(stableTurn.id))
  assert.ok(!model.calls.at(-1).includes('const userEdit'))
  console.log('PASS same-status edits and oversized worktrees suppressed. Only the stable project continued.')
} finally {
  try {
    writeFileSync(join(env.HOME, 'release'), '')
    run('stop')
    await until(() => run('status').startsWith('stopped'))
  } finally {
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
