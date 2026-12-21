// Real App Server histories in a disposable home. Only the loopback model replies.
// Gate the first discovery poll so the branch switch is deterministic on slow hosts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './server.mjs'
import { makeProject } from './projects.mjs'

const bin = resolve(process.argv[2] ?? 'target/debug/web-kit-agent')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wk-handoff-scope-')))
const model = await fixture(join(dir, 'private'))
const state = join(model.env.HOME, '.web-kit-agent')
const env = { ...model.env, CODEX_HOME: join(dir, 'codex-available') }
const run = (...args) => execFileSync(bin, args, { cwd: dir, env, encoding: 'utf8', timeout: 15000 })
const until = async (condition) => {
  const deadline = Date.now() + 30000
  while (!condition()) {
    if (Date.now() > deadline)
      throw new Error(run('status') + '\n' + readFileSync(join(state, 'agent.log'), 'utf8'))
    await wait(180)
  }
}
const stop = async () => {
  run('stop')
  await until(() => run('status').startsWith('stopped'))
}
const record = (turn) => {
  const base = join(state, 'checkpoints')
  if (!existsSync(base)) return
  const file = readdirSync(base, { recursive: true }).find((path) =>
    path.endsWith('-' + turn.id + '.json'),
  )
  if (file) return JSON.parse(readFileSync(join(base, file)))
}
const receipt = async (turn) => {
  await until(() => ['continued', 'checkpoint_only', 'needs_review'].includes(record(turn)?.status))
  return record(turn)
}
const instructions = [
  'Investigate the scoring feature.',
  'Proceed in read-only mode. Do not edit files yet.',
  'Continue with the investigation.',
]
const retained = (transfer, expected) => {
  assert.equal(transfer.status, 'continued', transfer.error)
  const prompt = model.calls.find((text) => text.includes(transfer.checkpoint.source.turn))
  assert.ok(prompt, 'The loopback model must actually receive the handoff')
  assert.ok(prompt.includes(instructions[1]), 'Submitted prompt lost the read-only restriction')
  assert.deepEqual(transfer.checkpoint.source.user_requests, expected)
  assert.ok(prompt.includes(JSON.stringify(expected)), 'Submitted instructions missing or out of order')
}

try {
  const projects = ['Switched', 'Stable', 'Scope', 'Oversized', 'Committed'].map((name) =>
    makeProject(join(dir, name)),
  )
  const [changed, same, scoped, large, moved] = projects
  const [a, b, c, d, e] = await Promise.all(projects.map((cwd) => model.start(cwd, 'workspace-write')))
  run('start', '--no-open')
  assert.match(run('status'), /waiting for Codex/)
  const old = await model.turn(a.id, 'Work on main only.', 4750)
  execFileSync('git', ['switch', '-q', '-c', 'other'], { cwd: changed, env: model.env })
  assert.equal((await model.read(a.id)).gitInfo.branch, 'main')
  const beforeCommit = await model.turn(e.id, 'Work on the initial commit only.', 4750)
  const git = (...args) =>
    execFileSync('git', args, { cwd: moved, env: model.env, encoding: 'utf8' }).trim()
  assert.equal((await model.read(e.id)).gitInfo.sha, git('rev-parse', 'HEAD'))
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Advance the same branch',
  )
  assert.equal(git('branch', '--show-current'), 'main')
  assert.notEqual((await model.read(e.id)).gitInfo.sha, git('rev-parse', 'HEAD'))
  await model.turn(b.id, 'Stay below half.', 4749)
  await model.turn(c.id, instructions[0], 4000)
  await model.turn(c.id, instructions[1], 4400)
  const current = await model.turn(c.id, instructions[2], 4750)
  await model.turn(d.id, 'Review these notes.', 4000)
  await model.turn(d.id, 'Notes: ' + 'x'.repeat(17000) + ' No edits.', 4400)
  const oversized = await model.turn(d.id, 'Continue reviewing.', 4750)
  assert.equal(existsSync(env.CODEX_HOME), false)
  const initialCalls = model.calls.length
  symlinkSync(model.env.CODEX_HOME, env.CODEX_HOME, 'junction')
  await until(() => run('status').includes('4749 / 9500'))
  const control = await model.turn(b.id, 'Now continue on main.', 4750)
  const [normal, first, limited] = await Promise.all([control, current, oversized].map(receipt))
  let second
  const next = 'Check the other cases.'
  if (first.status === 'continued') {
    await model.resume(first.new_thread, scoped, 'workspace-write')
    second = await receipt(await model.turn(first.new_thread, next, 4750))
  }
  // Drain in-flight writers before making negative assertions about requests.
  await stop()
  const laterCalls = model.calls.slice(initialCalls)
  const notSubmitted = (turn, cwd) => {
    const transfer = record(turn)
    if (transfer) {
      assert.equal(transfer.status, 'checkpoint_only')
      assert.equal(transfer.new_thread, undefined)
    }
    assert.ok(!laterCalls.some((text) => text.includes(turn.id) || text.includes(cwd)))
  }
  await test('branch switch before discovery suppresses submission', () => notSubmitted(old, changed))
  await test('a new commit on the same branch suppresses submission', () =>
    notSubmitted(beforeCommit, moved))
  await test('a 50% turn on the original branch continues exactly once', async () => {
    assert.equal(normal.status, 'continued', normal.error)
    assert.equal(normal.checkpoint.source.used, 4750)
    assert.equal(normal.checkpoint.source.capacity, 9500)
    const fresh = await model.read(normal.new_thread)
    assert.equal(fresh.gitInfo.branch, 'main')
    assert.equal(fresh.cwd, same)
    assert.equal(fresh.turns.length, 1)
    assert.equal(model.calls.filter((text) => text.includes(control.id)).length, 1)
  })
  await test('intervening user constraints survive the first handoff', () =>
    retained(first, instructions))
  await test('a later human turn inherits the same ordered instructions', () => {
    assert.ok(second, 'First continuation did not run')
    retained(second, [...instructions, next])
  })
  await test('over-budget instructions save a checkpoint without submission', () => {
    assert.equal(limited.status, 'checkpoint_only')
    notSubmitted(oversized, large)
  })
} finally {
  try {
    await stop()
  } finally {
    await model.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
