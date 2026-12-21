// A short follow-up cannot re-establish limits from an earlier monitoring
// session. Observe the submitted text in a real App Server's loopback model.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './server.mjs'
import { makeProject } from './projects.mjs'

const bin = resolve(process.argv[2] ?? 'target/debug/web-kit-agent')
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'wk-restart-')))
const client = await fixture(join(tmp, 'private'))
const state = join(client.env.HOME, '.web-kit-agent')
const run = (...args) =>
  execFileSync(bin, args, { cwd: tmp, env: client.env, encoding: 'utf8', timeout: 15000 })
const until = async (check) => {
  const deadline = Date.now() + 30000
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(run('status') + '\n' + readFileSync(join(state, 'agent.log'), 'utf8'))
    }
    await wait(180)
  }
}
const start = async () => {
  run('start', '--no-open')
  await until(() => run('status').includes('listening'))
}
const stop = async () => {
  run('stop')
  await until(() => run('status').startsWith('stopped'))
}
const receipts = () => {
  const path = join(state, 'checkpoints')
  if (!existsSync(path)) return []
  return readdirSync(path, { recursive: true })
    .filter((p) => p.endsWith('.json'))
    .map((p) => JSON.parse(readFileSync(join(path, p), 'utf8')))
}
const receipt = async (turn) => {
  const find = () => receipts().find((r) => r.checkpoint.source.turn === turn.id)
  await until(() => ['checkpoint_only', 'continued', 'needs_review'].includes(find()?.status))
  return find()
}
const submissions = (turn) => client.calls.filter((text) => text.includes(turn.id))
const withheld = (turn, report) => {
  assert.equal(report.status, 'checkpoint_only', report.error)
  assert.equal(report.checkpoint.source.requests_incomplete, true)
  assert.equal(report.new_thread, undefined)
  assert.equal(submissions(turn).length, 0)
}

try {
  const [one, two, three] = ['Existing', 'Interrupted', 'New'].map((p) => makeProject(join(tmp, p)))
  const old = await client.start(one, 'workspace-write')
  await client.turn(old.id, 'BEFORE_ACTIVATION Only explain, never edit.', 4200)
  await start()
  const preexisting = await client.turn(old.id, 'Continue.', 4750)
  const preexistingRecord = await receipt(preexisting)
  await test('an ambiguous follow-up to a pre-activation task saves only a checkpoint', () =>
    withheld(preexisting, preexistingRecord))

  const interrupted = await client.start(two, 'workspace-write')
  await client.turn(interrupted.id, 'BEFORE_RESTART Investigate only. Do not change any files.', 4400)
  await until(() => run('status').includes('4400 / 9500'))
  await stop()
  await start()

  const fresh = await client.start(three, 'workspace-write')
  const task = 'WEB_KIT_NEW_TASK\nSummarize the scoring function without editing files.'
  const resumed = await client.turn(interrupted.id, 'Continue.', 4750)
  const replacement = await client.turn(old.id, task, 4750)
  const normal = await client.turn(fresh.id, 'Explain test coverage for score.mjs.', 4750)
  const [limited, replaced, ordinary] = await Promise.all([resumed, replacement, normal].map(receipt))
  // The generated chat links back to its source receipt. A deliberately
  // separate task must not pick up instructions from that receipt.
  assert.equal(ordinary.status, 'continued', ordinary.error)
  await client.resume(ordinary.new_thread, three, 'workspace-write')
  const separate = await client.turn(
    ordinary.new_thread,
    'WEB_KIT_NEW_TASK\nList the project dependencies without editing files.',
    4750,
  )
  const linked = await receipt(separate)
  await stop()

  await test('restarting the monitor cannot silently drop a previously observed limit', () =>
    withheld(resumed, limited))
  await test('an explicit new task in an existing thread can continue once', () => {
    assert.equal(replaced.status, 'continued', replaced.error)
    assert.equal(replaced.checkpoint.source.requests_incomplete, false)
    assert.equal(replaced.checkpoint.source.user_requests.length, 1)
    assert.equal(submissions(replacement).length, 1)
    assert.match(submissions(replacement)[0], /Summarize the scoring function/)
  })
  await test('a new desktop thread can continue without a marker', () => {
    assert.equal(submissions(normal).length, 1)
    assert.equal(ordinary.checkpoint.project, three)
  })
  await test('a new task in a linked chat replaces inherited instructions', () => {
    assert.equal(linked.status, 'continued', linked.error)
    assert.equal(linked.checkpoint.source.requests_incomplete, false)
    assert.equal(linked.checkpoint.source.user_requests.length, 1)
    assert.equal(submissions(separate).length, 1)
    assert.match(submissions(separate)[0], /List the project dependencies/)
    assert.doesNotMatch(submissions(separate)[0], /Explain test coverage/)
  })
  await test('only complete tasks are forwarded and earlier requests stay private', () => {
    const hidden = /BEFORE_ACTIVATION|BEFORE_RESTART/
    assert.doesNotMatch(JSON.stringify(receipts()), hidden)
    const prompts = client.calls.filter((text) => text.includes('Web Kit checkpoint'))
    assert.doesNotMatch(prompts.join('\n'), hidden)
    assert.equal(prompts.length, 3)
  })
} finally {
  try {
    await stop()
  } finally {
    await client.close()
    rmSync(tmp, { recursive: true, force: true })
  }
}
