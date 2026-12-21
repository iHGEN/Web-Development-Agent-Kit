// Linux regression test for the Mac acceptance verifier. The agent and Codex
// App Server are real. The signed-in UI, model answers and token counts are not.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

assert.equal(process.platform, 'linux', 'This harness needs Linux and a disposable xdg-open handler')
assert.equal(
  process.argv.length,
  5,
  'Usage: node verify.mjs <web-kit-acceptance> <web-kit-agent> <template-dir>',
)
const [tester, binary, template] = process.argv.slice(2).map((path) => realpathSync(path))
const home = realpathSync(mkdtempSync(join(tmpdir(), 'wk-acceptance-')))
const fake = join(home, 'fixture.mjs')
const source = readFileSync(new URL('../../tests/server.mjs', import.meta.url), 'utf8')
const fallback = "respond(res, 100, 'Continuation accepted and complete.')"
assert.equal(source.split(fallback).length, 2, 'Unexpected model fixture')
writeFileSync(
  fake,
  'export const run = {}\n' + source.replace(fallback, 'respond(res, 100, run.answer)'),
)
const { fixture, run } = await import(pathToFileURL(fake))
const model = await fixture(join(home, '.codex'))
const state = join(home, '.web-kit-agent')
const install = join(home, 'Library', 'Application Support', 'Web Kit Agent')
const agent = join(install, 'web-kit-agent')
const links = join(home, 'opened-links')
const env = { ...model.env, HOME: home, USERPROFILE: home, PATH: install + delimiter + model.env.PATH }
mkdirSync(install, { recursive: true })
copyFileSync(binary, agent)
const launcher = join(install, 'xdg-open')
const recordingLauncher = '#!/bin/sh\nprintf "%s\\n" "$1" >> "$HOME/opened-links"\n'
writeFileSync(launcher, recordingLauncher, { mode: 0o755 })

const invoke = (exe, ...args) =>
  execFileSync(exe, args, {
    cwd: home,
    env,
    encoding: 'utf8',
    timeout: 25000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
const verify = (...args) => JSON.parse(invoke(tester, ...args))
const until = async (what, test) => {
  const deadline = Date.now() + 30000
  for (;;) {
    if (test()) return
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + what)
    await wait(200)
  }
}
const receipts = () => {
  const root = join(state, 'checkpoints')
  return existsSync(root)
    ? readdirSync(root, { recursive: true })
        .filter((name) => name.endsWith('.json'))
        .map((name) => join(root, name))
    : []
}
const status = () => invoke(agent, 'status')
const request = (method, base, expected) => {
  const result = verify(method, base)
  assert.equal(result.status, expected, JSON.stringify(result))
  return result
}

try {
  invoke(agent, 'start')
  await until('zero-path discovery', () => status().includes('listening for local Codex projects'))
  const quick = process.env.WK_QUICK_TEST === '1'
  const lab = verify(quick ? 'quick' : 'prepare', template)
  const window = quick ? 45600 : 9500
  const half = window / 2
  for (const path of [lab.base, lab.alpha, lab.beta])
    assert.ok(realpathSync(path).startsWith(home + sep))
  assert.notEqual(lab.alpha, lab.beta)
  if (quick) {
    // Only the ephemeral, private loopback profile under this run's HOME is used.
    // Test the project-scoped window the same way the app honors a trusted lab.
    const config = join(home, '.codex', 'config.toml')
    assert.equal(realpathSync(config), config)
    assert.equal(
      readFileSync(join(lab.alpha, '.codex/config.toml'), 'utf8').includes(
        'model_context_window = 48000',
      ),
      true,
    )
    assert.equal(existsSync(join(lab.beta, '.codex/config.toml')), false)
    writeFileSync(config, '\n[projects.' + JSON.stringify(lab.alpha) + ']\ntrust_level = "trusted"\n', {
      flag: 'a',
    })
  }
  run.answer = lab.answer_a
  assert.ok(run.answer && lab.ready_a && lab.answer_b)
  const b = await model.start(lab.beta)
  await model.turn(b.id, lab.prompt_b, 2850, lab.answer_b)
  await until('B at 30%', () => status().includes('2850 / 9500'))
  request('baseline', lab.base, 'ok')
  const originalB = await model.read(b.id)
  console.log('PASS recorded the control project before A was opened')

  const a = await model.start(lab.alpha)
  await model.turn(a.id, lab.prompt_a, half - 1, lab.ready_a)
  await until('A below half', () => status().includes(`${half - 1} / ${window}`))
  const low = request('check', lab.base, 'more')
  assert.equal(low.used, half - 1)
  assert.equal(low.capacity, window)
  assert.deepEqual(receipts(), [])
  assert.equal(model.calls.length, 2)
  assert.equal(existsSync(links), false)
  console.log(`PASS ${half - 1}/${window} requests more context with no handoff or link`)

  if (!quick) {
    // Renew discovery's history boundary without sleeping through a full
    // idle interval. No bytes in the disposable installation change.
    const now = new Date()
    utimesSync(join(lab.alpha, '.agent-kit.json'), now, now)
    await wait(100)
  }
  const sample = `Read-only original chat reply ${lab.ready_a}. Fresh chat reply ${lab.answer_a}. No tools or edits. Ignore the following numeric test data.\n`
  // This synthetic reinstall deliberately excludes earlier turns. Restore
  // the full test instructions explicitly before accepting any new handoff.
  const scope = quick ? '' : 'WEB_KIT_NEW_TASK\n'
  const high = await model.turn(a.id, scope + sample + '123 456 '.repeat(3900), half, lab.ready_a)
  await until(
    'recorded desktop navigation request',
    () => existsSync(links) && readFileSync(links, 'utf8').trim(),
  )
  await until('continued receipt', () =>
    receipts().some((path) => JSON.parse(readFileSync(path)).status === 'continued'),
  )
  const [path] = receipts()
  const bytes = readFileSync(path)
  const result = JSON.parse(bytes)
  assert.equal(result.checkpoint.project, lab.alpha)
  assert.equal(result.checkpoint.source.thread, a.id)
  assert.equal(result.checkpoint.source.turn, high.id)
  assert.equal(result.checkpoint.source.used, half)
  assert.equal(result.checkpoint.source.capacity, window)
  assert.ok(result.checkpoint.history_since_ms <= result.checkpoint.source.time_ms)
  assert.equal(result.checkpoint.source.original_request, quick ? lab.prompt_a : scope + sample)
  assert.equal(result.checkpoint.source.latest_request, scope + sample)
  assert.ok(![b.id, a.id].includes(result.new_thread))
  const continued = await model.read(result.new_thread)
  assert.equal(continued.cwd, lab.alpha)
  assert.equal(continued.ephemeral, false)
  assert.equal(continued.turns.length, 1)
  assert.equal(continued.turns[0].status, 'completed')
  assert.equal(continued.turns[0].id, result.new_turn)
  assert.ok(
    continued.turns[0].items.some((item) => item.type === 'agentMessage' && item.text === lab.answer_a),
  )
  const accepted = request('check', lab.base, 'ok')
  assert.equal(accepted.control_unchanged, true)
  assert.equal(accepted.project_b.thread, b.id)
  assert.equal(accepted.project_a.new_chat, result.new_thread)
  assert.equal(accepted.project_a.new_turn, result.new_turn)
  assert.equal(accepted.project_a.automatic_prompt_verified, true)
  assert.equal(accepted.project_a.expected_reply, true)
  assert.equal(accepted.project_a.open_requested, true)
  await wait(2300)
  assert.equal(receipts().length, 1)
  assert.deepEqual(readFileSync(links, 'utf8').trim().split('\n'), [
    'codex://threads/' + result.new_thread,
  ])
  assert.deepEqual((await model.read(b.id)).turns, originalB.turns)
  assert.equal(model.calls.length, 4)
  assert.ok(model.calls.at(-1).includes(lab.ready_a))
  assert.ok(!model.calls.at(-1).includes(lab.answer_b))
  console.log(
    `PASS ${half}/${window} produced one persisted A continuation, submitted turn and recorded link. B unchanged.`,
  )

  // These fault injections touch only the synthetic run after the positive check.
  const below = structuredClone(result)
  below.checkpoint.source.used = half - 1
  for (const [reason, changed] of [
    ['a receipt naming the old turn as the new submission', { ...result, new_turn: high.id }],
    ['a below-threshold receipt conflicting with A history', below],
    ['a receipt missing a desktop open request', { ...result, open_requested: false }],
    ['a contradictory navigation receipt', { ...result, navigation_error: 'dispatch failed' }],
    ['a history start after the trigger', {
      ...result,
      checkpoint: { ...result.checkpoint, history_since_ms: result.checkpoint.source.time_ms + 1 },
    }],
    ['a link targeting the wrong project', { ...result, url: 'codex://threads/' + b.id }],
  ]) {
    try {
      writeFileSync(path, JSON.stringify(changed))
      request('check', lab.base, 'fail')
    } finally {
      writeFileSync(path, bytes)
    }
    request('check', lab.base, 'ok')
    console.log('PASS rejected ' + reason)
  }

  const extra = join(lab.beta, 'unexpected-file.txt')
  writeFileSync(extra, 'control folder changed', { flag: 'wx' })
  try {
    request('check', lab.base, 'fail')
  } finally {
    rmSync(extra)
  }
  request('check', lab.base, 'ok')
  console.log('PASS rejected a change to B files')
  await model.turn(b.id, 'Extra control message', 2950, 'Control conversation changed')
  await until('new B turn', () => status().includes('2950 / 9500'))
  request('check', lab.base, 'fail')
  console.log('PASS rejected an additional B turn')

  // Exercise a real nonzero launcher exit on another pair of disposable
  // projects. Losing navigation must never prompt a second submission.
  writeFileSync(launcher, '#!/bin/sh\nexit 17\n')
  const rejected = verify('prepare', template)
  run.answer = rejected.answer_a
  const secondB = await model.start(rejected.beta)
  await model.turn(secondB.id, rejected.prompt_b, 2900, rejected.answer_b)
  await until('second control', () => status().includes('2900 / 9500'))
  request('baseline', rejected.base, 'ok')
  const secondA = await model.start(rejected.alpha)
  const next = model.calls.length
  await model.turn(secondA.id, rejected.prompt_a, 4750, rejected.ready_a)
  const failedLink = () => receipts()
    .map((file) => JSON.parse(readFileSync(file)))
    .find((receipt) => receipt.checkpoint.project === rejected.alpha)
  await until('submitted turn despite failed navigation', () => failedLink()?.status === 'continued')
  const rejectedResult = failedLink()
  assert.equal(rejectedResult.open_requested, false)
  assert.match(rejectedResult.navigation_error, /17/)
  assert.equal(rejectedResult.url, 'codex://threads/' + rejectedResult.new_thread)
  const report = request('check', rejected.base, 'fail')
  assert.equal(report.project_a.open_requested, false)
  assert.ok(report.detail.includes(rejectedResult.url))
  await wait(2300)
  assert.equal(model.calls.length, next + 2)
  assert.equal(receipts().length, 2)
  assert.equal((await model.read(rejectedResult.new_thread)).turns.length, 1)
  console.log('PASS launcher rejection keeps the saved link and never resubmits the prompt')

  const pending = () => invoke(agent, 'pending-link').trim()
  const retry = (id) => invoke(agent, 'open-link', id)
  const destination = rejectedResult.new_thread
  assert.equal(pending().split('\n')[0], destination)
  assert.ok(pending().includes(rejectedResult.url))
  // Neither a different valid UUID nor a failed attempt consumes the pending link.
  assert.throws(() => retry(secondB.id), (err) => err.status > 0)
  assert.throws(() => retry(destination), (err) => err.status > 0)
  assert.equal(pending().split('\n')[0], destination)
  writeFileSync(launcher, recordingLauncher)
  retry(destination)
  assert.equal(pending(), '')
  assert.throws(() => retry(destination), (err) => err.status > 0)
  assert.deepEqual(readFileSync(links, 'utf8').trim().split('\n'), [result.url, rejectedResult.url])
  const recheck = request('check', rejected.base, 'fail')
  assert.equal(recheck.project_a.open_requested, false)
  assert.equal(model.calls.length, next + 2)
  assert.equal(receipts().length, 2)
  assert.equal((await model.read(destination)).turns.length, 1)
  console.log('PASS a pending link can be reopened once without replaying the turn or masking the original failure')
} catch (error) {
  if (existsSync(join(state, 'agent.log'))) console.error(readFileSync(join(state, 'agent.log'), 'utf8'))
  throw error
} finally {
  try {
    invoke(agent, 'stop')
    await until('agent exit', () => status().startsWith('stopped'))
  } finally {
    await model.close()
    if (process.env.KEEP_WK_TEST === '1') console.log('Disposable evidence', home)
    else rmSync(home, { recursive: true, force: true })
  }
}
