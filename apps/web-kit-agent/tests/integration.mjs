// Starts a separate 'desktop' protocol client and a real Rust background supervisor.
// No production account, real URL handler, existing project, or paid model is used.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { join, resolve, delimiter } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fixture } from './server.mjs'
import { makeProject } from './projects.mjs'

const bin = resolve(
  process.argv[2] ?? fileURLToPath(new URL('../target/debug/web-kit-agent', import.meta.url)),
)
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'wk-background-')))
const alpha = makeProject(join(tmp, 'GameHub A')),
  beta = makeProject(join(tmp, 'GameHub B')),
  plain = makeProject(join(tmp, 'Plain'), false)
const edit = process.env.WK_EDIT === 'mcp' ? 'mcp' : process.env.WK_EDIT === 'native'
const model = await fixture(join(tmp, 'private'), { edit, target: alpha })
const score = () =>
  spawnSync(process.execPath, ['--test', 'score.test.mjs'], {
    cwd: alpha,
    encoding: 'utf8',
    env: model.env,
    timeout: 8000,
  })
const { env } = model
const agent = join(env.HOME, '.web-kit-agent')
const log = () =>
  existsSync(join(agent, 'agent.log')) ? readFileSync(join(agent, 'agent.log'), 'utf8') : ''
const run = (...args) =>
  execFileSync(bin, args, {
    cwd: tmp,
    env,
    encoding: 'utf8',
    timeout: 16000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
const files = () => {
  const dir = join(agent, 'checkpoints')
  return existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(join(dir, f))))
    : []
}
const digest = (dir) => {
  const hash = createHash('sha256')
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((x) => x.isFile() && !x.parentPath.startsWith(join(dir, '.git')))
    .map((x) => join(x.parentPath, x.name))
    .sort()) {
    hash.update(f).update(readFileSync(f))
  }
  return hash.digest('hex')
}
const until = async (fn, reason, limit = 16000) => {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > limit) throw new Error('Timeout waiting for ' + reason)
    await wait(150)
  }
}
const stop = async () => {
  run('stop')
  await until(() => run('status').startsWith('stopped'), 'graceful stop')
}
const onLinux = process.platform === 'linux'
const args = ['start', ...(onLinux ? [] : ['--no-open']), alpha, beta, plain]
if (onLinux) {
  writeFileSync(join(tmp, 'xdg-open'), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$HOME/opened-links"\n', {
    mode: 0o755,
  })
  env.PATH = tmp + delimiter + env.PATH
}
try {
  const servers = await Promise.all([alpha, beta, plain].map((x) => model.start(x)))
  const [a, b, c] = servers.map((x) => x.id)
  assert.equal(servers[0].originator, 'Codex Desktop')
  console.log('Real client has three open threads', a, b, c)
  assert.equal(existsSync(join(plain, '.agent-kit.json')), false)
  assert.equal(spawnSync(bin, ['watch', plain], { env, timeout: 4000 }).status, 1)
  const nested = makeProject(join(alpha, 'nested'))
  const conflict = spawnSync(bin, ['watch', alpha, nested], { env, timeout: 5000, encoding: 'utf8' })
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /Overlapping project roots/)
  rmSync(nested, { recursive: true })
  console.log('PASS nested project pair rejected')
  const before = [alpha, beta, plain].map(digest)
  if (edit) {
    const regression = score()
    assert.equal(regression.status, 1)
    assert.match(regression.stdout, /pass 3/)
    assert.match(regression.stdout, /fail 1/)
  }
  await model.turn(a, 'PREACTIVATION_DO_NOT_FORWARD', 9310, 'Old work.')
  console.log('PASS opened a prior turn at 98% before enabling the agent')
  console.log(run(...args).trim())
  await until(
    () => log().includes('watching ' + alpha) && log().includes('watching ' + beta),
    'both observers',
  )
  const status = run('status')
  assert.ok(!status.includes(plain))
  assert.equal(spawnSync(bin, ['start', alpha], { env }).status, 1)
  const aText =
    'WEB_KIT_NEW_TASK\nALPHA_ONLY Fix score(points). Continue with the final clamp in score.mjs. Preserve negative intermediate totals.'
  await Promise.all([
    model.turn(a, aText, 4749, 'Investigated the failure. Next, implement the final clamp.'),
    model.turn(b, 'BETA_SECRET leave this project as-is', 2850, 'Still below threshold.'),
    model.turn(c, 'PLAIN_SECRET No kit installed', 9025, 'Uninstalled control.'),
  ])
  await until(
    () => log().includes(a + ' 4749/9500') && log().includes(b + ' 2850/9500'),
    'below-threshold observations',
  )
  assert.equal(files().length, 0)
  assert.equal(model.calls.length, 4)
  const b1 = await model.read(b),
    c1 = await model.read(c)
  const reply = 'Next step is ALPHA_CLAMP. Change score.mjs and run node --test.'
  const crossed = await model.turn(a, 'Finish the target fix without changing tests.', 4750, reply)
  await until(
    () => files().some((x) => x.status === 'continued' || x.status === 'needs_review'),
    'handoff and auto-submit',
    26000,
  )
  const [report] = files()
  assert.equal(report.status, 'continued', report.error)
  const { checkpoint, new_thread: newId, new_turn: newTurn } = report
  assert.equal(checkpoint.source.turn, crossed.id)
  assert.equal(checkpoint.source.used, 4750)
  assert.equal(checkpoint.source.capacity, 9500)
  assert.equal(checkpoint.source.original_request, aText)
  assert.equal(checkpoint.source.latest_result, reply)
  assert.equal(checkpoint.project, alpha)
  assert.ok(![a, b, c].includes(newId))
  assert.equal(model.calls.length, 6)
  const sent = model.calls.at(-1)
  assert.match(sent, /ALPHA_ONLY/)
  assert.match(sent, /ALPHA_CLAMP/)
  assert.doesNotMatch(sent, /BETA_SECRET|PLAIN_SECRET|PREACTIVATION_DO_NOT_FORWARD/)
  const opened = await model.read(newId)
  assert.equal(opened.cwd, alpha)
  assert.equal(opened.ephemeral, false)
  assert.equal(opened.turns.length, 1)
  assert.equal(opened.turns[0].id, newTurn)
  assert.equal(opened.turns[0].status, 'completed')
  const items = JSON.stringify(opened.turns[0].items)
  assert.ok(items.includes('Continuation accepted and complete.'), items.slice(-1200))
  if (edit) {
    if (edit === 'mcp')
      assert.ok(
        opened.turns[0].items.some(
          (item) =>
            item.type === 'mcpToolCall' &&
            item.server === 'score' &&
            item.tool === 'clamp' &&
            item.status === 'completed',
        ),
      )
    const results = score()
    assert.equal(results.status, 0, results.stdout)
    assert.match(results.stdout, /pass 4/)
    assert.equal(
      execFileSync('git', ['diff', '--name-only'], { cwd: alpha, env, encoding: 'utf8' }).trim(),
      'score.mjs',
    )
    assert.equal(
      execFileSync('git', ['status', '--porcelain'], { cwd: alpha, env, encoding: 'utf8' }).trim(),
      'M score.mjs',
    )
    console.log(
      'PASS via',
      edit,
      'scoring regression went from 3/4 to 4/4. Only score.mjs changed in A.',
    )
  }
  if (onLinux) {
    const links = join(env.HOME, 'opened-links')
    await until(() => existsSync(links), 'deep-link request')
    assert.deepEqual(readFileSync(links, 'utf8').trim().split('\n'), ['codex://threads/' + newId])
  }
  assert.deepEqual((await model.read(b)).turns, b1.turns)
  assert.deepEqual((await model.read(c)).turns, c1.turns)
  assert.equal((await model.read(a)).turns.length, 3)
  await wait(2500)
  assert.equal(files().length, 1)
  assert.deepEqual([beta, plain].map(digest), before.slice(1))
  if (!edit) assert.equal(digest(alpha), before[0])
  const finalStatus = run('status')
  assert.ok(
    finalStatus.includes(newId) && finalStatus.includes('30.00%') && finalStatus.includes('50.00%'),
    finalStatus,
  )
  console.log(finalStatus)
  if (process.env.WK_INSPECT === '1') await wait(9000)
  assert.ok(!log().includes(c))
  console.log('PASS 4749/9500 stayed. 4750/9500 rolled once to', newId, 'and submitted to', newTurn)
  console.log(
    'PASS beta kept the original thread at 30%. Non-kit control ignored at 95%. All B and non-kit files and turns unchanged.',
  )
  await stop()
  run(...args)
  await until(() => log().split('watching ' + alpha).length >= 3, 'restart')
  await wait(2300)
  assert.equal(files().length, 1)
  assert.equal(model.calls.length, 6)
  const kit = join(beta, '.agent-kit.json')
  renameSync(kit, kit + '.off')
  await model.turn(b, 'BETA_DISABLED after kit removal', 7600, 'No rollover please.')
  await wait(5200)
  assert.equal(files().length, 1)
  assert.equal(model.calls.length, 7)
  console.log('PASS restart did not replay. Removing Web Kit prevented another handoff at 80%.')
  await stop()
  console.log('PASS background stop')
  if (!edit) {
    run('start', '--preview', alpha)
    await model.turn(a, 'Preview a new proposed change.', 5500)
    await until(() => run('status').includes('preview ready'), 'preview')
    assert.equal(files().length, 1)
    assert.equal(model.calls.length, 8)
    await stop()
    console.log('PASS preview produces neither a checkpoint nor a new turn')
    run('start', '--no-open', alpha)
    const git = (...args) => execFileSync('git', args, { cwd: alpha, env, encoding: 'utf8' })
    git('checkout', '-q', '-b', 'other-branch')
    await until(() => log().includes('Branch or HEAD changed'), 'pause on branch switch')
    await model.turn(a, 'Do not hand this task to main.', 5800)
    await wait(2400)
    git('checkout', '-q', 'main')
    await wait(5100)
    assert.equal(files().length, 1)
    assert.equal(model.calls.length, 9)
    console.log('PASS no task from another branch carried over after switching back')
    await model.turn(a, 'Checkpoint only', 5800, 'x'.repeat(8400) + ' WEB_KIT_STOP')
    await until(() => files().some((x) => x.status === 'checkpoint_only'), 'stop marker')
    assert.equal(files().length, 2)
    assert.equal(model.calls.length, 10)
    console.log('PASS long final answer ending in WEB_KIT_STOP saved one checkpoint and stopped')
    await stop()
  }
} catch (err) {
  console.error(log())
  throw err
} finally {
  try {
    await stop()
  } catch {}
  await model.close()
  if (process.env.KEEP_WK_TEST) console.log('Test evidence', tmp)
  else rmSync(tmp, { force: true, recursive: true })
}
