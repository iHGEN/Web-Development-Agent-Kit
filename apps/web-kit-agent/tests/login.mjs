// Sign-in can happen long before the user opens Codex. This uses no live
// desktop, login registry, or account. Only a temporary home is changed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './server.mjs'
import { makeProject } from './projects.mjs'

const bin = resolve(process.argv[2] ?? 'target/debug/web-kit-agent')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wk-login-')))
const home = join(dir, 'user')
const codex = join(home, '.codex')
const state = join(home, '.web-kit-agent')
mkdirSync(home)
const env = {
  HOME: home,
  USERPROFILE: home,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  CODEX_HOME: codex,
  GIT_CONFIG_NOSYSTEM: '1',
  SystemRoot: process.env.SystemRoot,
  NO_PROXY: '127.0.0.1,localhost',
}
const run = (...args) => execFileSync(bin, args, { env, cwd: home, encoding: 'utf8', timeout: 14000 })
const until = async (predicate) => {
  const stop = Date.now() + 28000
  while (!predicate()) {
    if (Date.now() > stop)
      throw new Error(run('status') + '\n' + readFileSync(join(state, 'agent.log'), 'utf8'))
    await wait(180)
  }
}
const records = () => {
  const base = join(state, 'checkpoints')
  return existsSync(base)
    ? readdirSync(base, { recursive: true })
        .filter((name) => name.endsWith('.json'))
        .map((name) => JSON.parse(readFileSync(join(base, name), 'utf8')))
    : []
}
let client
try {
  run('start', '--no-open')
  assert.equal(existsSync(codex), false)
  assert.match(run('status'), /^running[\s\S]*waiting for Codex/)
  console.log('PASS started at login without a Codex home, without creating one')
  client = await fixture(codex)
  const folder = makeProject(join(dir, 'New Web Kit folder'), true, 'none')
  const newRepo = makeProject(join(dir, 'New empty repository'), true, 'unborn')
  const a = await client.start(folder)
  const b = await client.start(newRepo)
  await client.turn(
    a.id,
    'Use the same Web Kit folder for the next step',
    4750,
    'Check the scoring tests.',
  )
  await client.turn(b.id, 'Save progress here', 4800, 'Done. WEB_KIT_DONE')
  await until(
    () =>
      records().length === 2 &&
      records().every((r) => ['continued', 'checkpoint_only', 'needs_review'].includes(r.status)),
  )
  const plain = records().find((r) => r.checkpoint.project === folder)
  const fresh = records().find((r) => r.checkpoint.project === newRepo)
  assert.equal(plain?.status, 'continued', plain?.error)
  assert.equal(plain.checkpoint.checkout.git, false)
  assert.equal((await client.read(plain.new_thread)).cwd, folder)
  assert.ok(!existsSync(join(folder, '.git')))
  assert.equal(fresh?.status, 'checkpoint_only')
  assert.equal(fresh.checkpoint.checkout.git, true)
  assert.equal(fresh.checkpoint.checkout.head, null)
  assert.equal(fresh.checkpoint.checkout.branch, 'main')
  assert.equal(client.calls.length, 3)
  console.log(
    'PASS detected Codex after login without restarting. Non-Git folder continued at 50% and a repository without commits saved its own checkpoint.',
  )
} finally {
  try {
    run('stop')
    await until(() => run('status').startsWith('stopped'))
  } finally {
    if (client) await client.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
