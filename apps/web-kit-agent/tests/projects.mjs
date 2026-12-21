import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const installer = join(root, 'scripts', 'agent-kit.mjs')

// A disposable Git project with one intentionally failing score regression.
export function makeProject(dir, installed = true, git = 'committed') {
  if (
    installed &&
    ![installer, join(root, 'pack', 'runtime'), join(root, 'VERSION')].every(existsSync)
  ) {
    throw new Error(
      'Web Kit source missing. Place the app in apps/web-kit-agent inside the Web-Development-Agent-Kit repository, then rerun the test.',
    )
  }
  mkdirSync(resolve(dir), { recursive: true })
  const cwd = realpathSync(dir)
  if (readdirSync(cwd).length) throw new Error('Fixture requires an empty project directory: ' + cwd)
  const home = mkdtempSync(join(tmpdir(), 'web-kit-agent-home-'))
  // Do not inherit Git overrides, provider variables, user profiles or hook settings.
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    WEB_KIT_USER_HOME: home,
    WEB_KIT_HOME: join(home, '.web-kit'),
    WEB_KIT_DISABLE_CONTEXT_SUPERVISOR: '1',
    WEB_KIT_DISABLE_SHELL_PROFILE: '1',
  }
  const run = (bin, ...args) => execFileSync(bin, args, { cwd, env, windowsHide: true, timeout: 30000 })
  try {
    if (git !== 'none') run('git', 'init', '--quiet', '-b', 'main')
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify(
        {
          name: 'gamehub-scores',
          private: true,
          type: 'module',
          scripts: { test: 'node --test' },
        },
        null,
        2,
      ) + '\n',
    )
    writeFileSync(
      join(cwd, 'score.mjs'),
      `export function score(points) {
  return points.reduce((total, delta) => total + delta, 0)
}
`,
    )
    writeFileSync(
      join(cwd, 'score.test.mjs'),
      `import assert from 'node:assert/strict'
import test from 'node:test'
import { score } from './score.mjs'

test('an empty round scores zero', () => assert.equal(score([]), 0))
test('deduct penalties', () => assert.equal(score([7, -4]), 3))
test('preserve negative intermediate scores', () => assert.equal(score([-8, 10]), 2))
test('clamp the final score to zero', () => assert.equal(score([3, -9]), 0))
`,
    )
    if (installed) run(process.execPath, installer, 'install', cwd)
    if (git !== 'committed') return cwd
    run('git', 'add', '--', '.')
    run(
      'git',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'Add GameHub score regression fixture',
    )
    return cwd
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
