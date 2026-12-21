// Two launches with no project arguments. All files, sessions and provider requests
// are isolated in a temporary home. No login items or desktop URI handlers run.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fixture } from './server.mjs'
import { makeProject } from './projects.mjs'

const bin = resolve(
  process.argv[2] ?? fileURLToPath(new URL('../target/debug/web-kit-agent', import.meta.url)),
)
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'wk-discovery-')))
const alpha = join(tmp, 'GameHub A')
// The tool demands a real target path before it can start. The empty folder
// becomes a Git project and receives Web Kit only after discovery is running.
mkdirSync(alpha)
const model = await fixture(join(tmp, 'private'), { edit: 'mcp', target: alpha })
const { env } = model
const state = join(env.HOME, '.web-kit-agent')
const run = (...args) =>
  execFileSync(bin, args, {
    env,
    cwd: tmp,
    timeout: 16000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
const status = () => run('status')
const records = () => {
  const dir = join(state, 'checkpoints')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true })
    .filter((path) => path.endsWith('.json'))
    .map((path) => JSON.parse(readFileSync(join(dir, path))))
}
const digest = (dir) => {
  const hash = createHash('sha256')
  const names = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.startsWith(join(dir, '.git')))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
  for (const file of names) hash.update(file).update(readFileSync(file))
  return hash.digest('hex')
}
const score = () =>
  spawnSync(process.execPath, ['--test', 'score.test.mjs'], {
    cwd: alpha,
    env,
    encoding: 'utf8',
    timeout: 8000,
  })
const until = async (description, predicate) => {
  const deadline = Date.now() + 30000
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + description + '\n' + status())
    await wait(200)
  }
}
const stop = async () => {
  run('stop')
  await until('graceful stop', () => status().startsWith('stopped'))
}
const receipt = async (turn) => {
  const lookup = () => records().find((report) => report.checkpoint.source.turn === turn.id)
  await until('receipt for ' + turn.id, () =>
    ['continued', 'checkpoint_only', 'needs_review'].includes(lookup()?.status),
  )
  const result = lookup()
  assert.notEqual(result.status, 'needs_review', result.error)
  return result
}
let foreground
let foregroundOutput = ''
try {
  run('start', '--no-open')
  const empty = status()
  assert.match(empty, /^running/)
  assert.match(empty, /discovery/i)
  assert.ok(!empty.includes(alpha))
  console.log('PASS started detached discovery before creating any projects')

  makeProject(alpha)
  const beta = makeProject(join(tmp, 'GameHub B'))
  const plain = makeProject(join(tmp, 'Plain'), false)
  const before = [beta, plain].map(digest)
  // Emulate the optional desktop folder hint in the isolated Codex home.
  // A saved but inactive project must not become monitored merely by existing.
  const hint = join(env.CODEX_HOME, '.codex-global-state.json')
  const active = JSON.stringify({
    'active-workspace-roots': [alpha, plain],
    'electron-saved-workspace-roots': [alpha, beta, plain],
  })
  writeFileSync(hint, active, { flag: 'wx' })
  await until('active folder hint before the first message', () => status().includes(alpha))
  const hinted = status()
  assert.ok(!hinted.includes(plain) && !hinted.includes(beta), hinted)
  assert.equal(readFileSync(hint, 'utf8'), active)
  writeFileSync(
    hint,
    JSON.stringify({
      'selected-remote-host-id': 'remote-test',
      'active-workspace-roots': [alpha, beta],
    }),
  )
  await until('remote hint ignored', () => !status().includes(alpha))
  assert.ok(!status().includes(beta))
  assert.equal(model.calls.length, 0)
  assert.deepEqual(records(), [])
  rmSync(hint)
  console.log(
    'PASS simulated desktop hint detected A before its first message. Saved-only, remote and non-kit roots were ignored.',
  )
  const initial = score()
  assert.equal(initial.status, 1, initial.stderr)
  assert.match(initial.stdout, /pass 3/)
  assert.match(initial.stdout, /fail 1/)
  const [{ id: a }, { id: b }, { id: c }] = await Promise.all(
    [alpha, beta, plain].map((dir) => model.start(dir)),
  )
  const first =
    'ALPHA_ONLY Correct score.mjs. Clamp the final score without discarding intermediate penalties.'
  await Promise.all([
    model.turn(a, first, 4749, 'The final clamp is still missing.'),
    model.turn(b, 'BETA_ONLY Leave this project alone.', 2850),
    model.turn(c, 'PLAIN_ONLY No Web Kit here.', 9025),
  ])
  await until('both discovered projects and below-threshold usage', () => {
    const text = status()
    return [alpha, beta, '4749 / 9500', '2850 / 9500'].every((item) => text.includes(item))
  })
  assert.ok(!status().includes(plain))
  assert.deepEqual(records(), [])
  assert.equal(model.calls.length, 3)
  const otherTurns = await Promise.all([b, c].map(async (id) => (await model.read(id)).turns))
  console.log(
    'PASS found A at 4749/9500 and B at 30%. No checkpoint, no enrollment of the plain project at 95%.',
  )

  const crossed = await model.turn(
    a,
    'Finish the fix without editing tests.',
    4750,
    'Apply ALPHA_CLAMP in score.mjs.',
  )
  const result = await receipt(crossed)
  assert.equal(result.status, 'continued')
  assert.equal(result.checkpoint.project, alpha)
  assert.equal(result.checkpoint.source.thread, a)
  assert.equal(result.checkpoint.source.original_request, first)
  assert.equal(result.checkpoint.source.used, 4750)
  assert.equal(result.checkpoint.source.capacity, 9500)
  assert.equal(records().length, 1)
  assert.equal(model.calls.length, 5)
  assert.match(model.calls.at(-1), /ALPHA_ONLY/)
  assert.match(model.calls.at(-1), /ALPHA_CLAMP/)
  assert.doesNotMatch(model.calls.at(-1), /BETA_ONLY|PLAIN_ONLY/)
  assert.ok(![a, b, c].includes(result.new_thread))
  const fresh = await model.read(result.new_thread)
  assert.equal(fresh.cwd, alpha)
  assert.equal(fresh.ephemeral, false)
  assert.equal(fresh.turns.length, 1)
  assert.equal(fresh.turns[0].id, result.new_turn)
  assert.equal(fresh.turns[0].status, 'completed')
  assert.ok(
    fresh.turns[0].items.some(
      (item) =>
        item.type === 'mcpToolCall' &&
        item.server === 'score' &&
        item.tool === 'clamp' &&
        item.status === 'completed',
    ),
  )
  const final = score()
  assert.equal(final.status, 0, final.stdout + final.stderr)
  assert.match(final.stdout, /pass 4/)
  assert.equal(
    execFileSync('git', ['status', '--porcelain'], { cwd: alpha, env, encoding: 'utf8' }).trim(),
    'M score.mjs',
  )
  assert.deepEqual(await Promise.all([b, c].map(async (id) => (await model.read(id)).turns)), otherTurns)
  assert.deepEqual([beta, plain].map(digest), before)
  console.log(
    'PASS one auto-submitted thread at 4750/9500. The MCP scoring test advanced from 3/4 to 4/4 in A. B and plain stayed unchanged.',
  )
  console.log(status())
  if (process.env.WK_INSPECT === '1') await wait(9000)

  const late = makeProject(join(tmp, 'Opened later'))
  const { id: d } = await model.start(late)
  const saved = await receipt(
    await model.turn(d, 'LATE_ONLY Save the first turn.', 5700, 'Work complete. WEB_KIT_DONE'),
  )
  assert.equal(saved.status, 'checkpoint_only')
  assert.equal(saved.checkpoint.project, late)
  assert.ok(status().includes(late))
  assert.equal(model.calls.length, 6)
  console.log(
    'PASS discovered a fourth project without restarting and saved its very first qualifying turn',
  )

  const marker = join(beta, '.agent-kit.json')
  renameSync(marker, marker + '.off')
  await until('B disabled by marker removal', () => !status().includes(beta))
  await model.turn(b, 'BETA_DISABLED Ignore this 80% turn.', 7600)
  // Two fresh turns in D provide positive evidence that discovery is still
  // polling while B is disabled, then again after its installation is restored.
  await model.turn(d, 'Check D while B is disabled.', 1900)
  await until('fresh D usage with B disabled', () => status().includes('1900 / 9500'))
  renameSync(marker + '.off', marker)
  await model.turn(d, 'Check D while B is restored.', 2375)
  await until('fresh D usage with B restored', () => status().includes('2375 / 9500'))
  const restored = await receipt(
    await model.turn(b, 'BETA_FRESH New work only.', 5100, 'Done. WEB_KIT_DONE'),
  )
  assert.equal(restored.status, 'checkpoint_only')
  assert.equal(restored.checkpoint.project, beta)
  assert.doesNotMatch(JSON.stringify(restored), /BETA_DISABLED/)
  assert.equal(records().length, 3)
  assert.equal(model.calls.length, 10)
  console.log(
    'PASS removing Web Kit suppressed the 80% handoff. A fresh turn qualified after restoring it.',
  )

  await stop()
  const inactive = await model.turn(d, 'OFFLINE_ONLY Never replay this turn.', 8075)
  foreground = spawn(bin, ['auto', '--no-open'], { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [foreground.stdout, foreground.stderr])
    stream.on('data', (data) => {
      foregroundOutput += data
    })
  await until('foreground discovery startup', () => {
    assert.equal(foreground.exitCode, null, foregroundOutput)
    const current = JSON.parse(readFileSync(join(state, 'watching.json')))
    return current.pid === foreground.pid && status().startsWith('running')
  })
  const resumed = await receipt(
    await model.turn(a, 'AFTER_RESTART Save this new turn.', 5500, 'Done. WEB_KIT_DONE'),
  )
  assert.equal(resumed.status, 'checkpoint_only')
  assert.equal(resumed.checkpoint.project, alpha)
  assert.doesNotMatch(JSON.stringify(resumed), /ALPHA_ONLY|OFFLINE_ONLY/)
  await stop()
  await until('foreground process exit', () => foreground.exitCode !== null)
  assert.equal(foreground.exitCode, 0, foregroundOutput)
  assert.equal(
    records().some((record) => record.checkpoint.source.turn === inactive.id),
    false,
  )
  assert.equal(records().length, 4)
  assert.equal(model.calls.length, 12)
  assert.deepEqual([beta, plain].map(digest), before)
  assert.deepEqual((await model.read(c)).turns, otherTurns[1])
  console.log(
    'PASS foreground login mode skipped the offline turn, accepted new work and stopped gracefully',
  )
} catch (error) {
  if (existsSync(join(state, 'agent.log'))) console.error(readFileSync(join(state, 'agent.log'), 'utf8'))
  if (foregroundOutput) console.error(foregroundOutput)
  throw error
} finally {
  try {
    await stop()
  } catch {}
  if (foreground && foreground.exitCode === null) foreground.kill()
  await model.close()
  if (process.env.KEEP_WK_TEST) console.log('Test evidence', tmp)
  else rmSync(tmp, { force: true, recursive: true })
}
