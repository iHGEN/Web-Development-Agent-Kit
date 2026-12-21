// Real app-server and on-disk history. Only the Responses model is synthetic.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

// The loopback model exposes only exec_command for patching. Codex recognizes
// this heredoc and routes it to its own apply_patch handler in the thread cwd.
const patch = `apply_patch <<'PATCH'
*** Begin Patch
*** Update File: score.mjs
@@
-  return points.reduce((total, delta) => total + delta, 0)
+  return Math.max(0, points.reduce((total, delta) => total + delta, 0))
*** End Patch
PATCH`

function respond(res, used, text, mcp = false) {
  const id = 'resp_' + randomUUID()
  const item =
    text == null
      ? {
          type: 'function_call',
          id: 'fc_' + randomUUID(),
          call_id: 'call_clamp_' + randomUUID(),
          ...(mcp ? { namespace: 'mcp__score', name: 'clamp' } : { name: 'exec_command' }),
          arguments: mcp ? '{}' : JSON.stringify({ cmd: patch }),
          status: 'completed',
        }
      : {
          type: 'message',
          id: 'msg_' + randomUUID(),
          role: 'assistant',
          phase: 'final_answer',
          status: 'completed',
          content: [{ type: 'output_text', text, annotations: [] }],
        }
  const output = Math.min(1, used)
  const usage = { input_tokens: used - output, output_tokens: output, total_tokens: used }
  const event = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  event('response.created', { response: { id, status: 'in_progress' } })
  event('response.output_item.added', {
    output_index: 0,
    item: {
      ...item,
      ...(item.type === 'message' ? { content: [] } : { arguments: '' }),
      status: 'in_progress',
    },
  })
  if (item.type === 'message') {
    event('response.output_text.delta', {
      output_index: 0,
      content_index: 0,
      item_id: item.id,
      delta: text,
    })
  } else {
    event('response.function_call_arguments.delta', {
      output_index: 0,
      item_id: item.id,
      delta: item.arguments,
    })
  }
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { id, status: 'completed', output: [item], usage } })
  res.end()
}

export async function fixture(home, { edit = false, target } = {}) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  home = realpathSync(home)
  if (readdirSync(home).length) throw new Error('Fixture needs an empty Codex home')
  const mcp = edit === 'mcp'
  if (mcp && (target !== realpathSync(target) || dirname(target) !== dirname(home) || target === home)) {
    throw new Error('Fixture project must be beside the isolated test home')
  }
  const env = {
    HOME: home,
    CODEX_HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    LANG: 'C.UTF-8',
    NO_PROXY: 'localhost,127.0.0.1',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const calls = []
  const scripted = new Map()
  const route = '/' + randomUUID() + '/v1'
  const model = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== route + '/responses') return res.writeHead(404).end()
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { input, prompt_cache_key } = JSON.parse(Buffer.concat(chunks))
      const user = input.findLastIndex((item) => item.role === 'user')
      const prompt = input[user].content.map((part) => part.text).join('')
      // A follow-up after a tool result belongs to the same user submission.
      const result =
        edit &&
        input
          .slice(user + 1)
          .find((item) => item.type === 'function_call_output' && item.call_id.startsWith('call_clamp_'))
      if (result) {
        const output = typeof result.output === 'string' ? result.output : JSON.stringify(result.output)
        const ok = mcp
          ? output.includes('Clamped the fixture score.mjs')
          : output.includes('Success. Updated the following files:') && output.includes('score.mjs')
        return respond(res, 100, ok ? 'Continuation accepted and complete.' : 'Patch blocked: ' + output)
      }
      // Codex uses the thread ID for the prompt cache key on these fresh threads.
      const answer = scripted.get(prompt_cache_key ?? req.headers['session-id'])
      // Codex can ask for an automatic summary before submitting the scripted prompt.
      if (answer && answer.prompt !== prompt) return respond(res, 100, 'Fixture context summary.')
      calls.push(prompt)
      if (answer) {
        answer.received = true
        respond(res, answer.used, answer.reply)
      } else if (edit) {
        respond(res, 100, null, mcp)
      } else {
        respond(res, 100, 'Continuation accepted and complete.')
      }
    } catch {
      res.writeHead(400).end()
    }
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const config = `model_provider = "lab"
model = "loopback"
model_context_window = 10000
project_doc_max_bytes = 0
check_for_update_on_startup = false
[analytics]
enabled = false
[model_providers.lab]
name = "Local test model"
base_url = "http://127.0.0.1:${model.address().port}${route}"
wire_api = "responses"
${
  mcp
    ? `[mcp_servers.score]
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([fileURLToPath(new URL('./score-tool.mjs', import.meta.url)), target])}
`
    : ''
}
`
  try {
    writeFileSync(join(home, 'config.toml'), config, { flag: 'wx' })
  } catch (error) {
    model.close()
    throw error
  }

  const proc = spawn('codex', ['app-server'], { cwd: home, env, windowsHide: true })
  const exited = new Promise((resolve) => proc.once('close', resolve))
  proc.stderr.resume()
  let sequence = 0
  const pending = new Map()
  function wait(key, method) {
    const { promise, resolve, reject } = Promise.withResolvers()
    const timeout = setTimeout(() => reject(new Error(method + ' timed out')), 30000)
    pending.set(key, { resolve, reject })
    return promise.finally(() => {
      pending.delete(key)
      clearTimeout(timeout)
    })
  }
  function fail(error) {
    for (const request of pending.values()) request.reject(error)
  }
  proc.on('error', fail)
  proc.stdin.on('error', fail)
  proc.once('close', (code) => fail(new Error('codex app-server exited (' + code + ')')))
  const send = (msg) => proc.stdin.write(JSON.stringify(msg) + '\n')
  function rpc(method, params) {
    const id = ++sequence
    const result = wait(id, method)
    send({ id, method, params })
    return result
  }
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const { id, method, params, result, error } = JSON.parse(line)
    if (id != null && method) {
      send({ id, error: { code: -32601, message: 'Unsupported fixture request' } })
    } else if (id != null) {
      if (error) pending.get(id)?.reject(new Error(error.message))
      else pending.get(id)?.resolve(result)
    } else if (method === 'turn/completed') {
      pending.get(params.threadId)?.resolve(params.turn)
    }
  })

  async function close() {
    proc.stdin.end()
    const kill = setTimeout(() => proc.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(kill)
    model.closeAllConnections()
    await new Promise((resolve) => model.close(resolve))
  }
  try {
    await rpc('initialize', { clientInfo: { name: 'Codex Desktop', version: '0.1.0' } })
    send({ method: 'initialized', params: {} })
  } catch (err) {
    await close()
    throw err
  }

  return {
    env,
    calls,
    close,
    async start(cwd, sandbox = edit ? 'workspace-write' : 'read-only') {
      const { thread } = await rpc('thread/start', {
        cwd,
        ephemeral: false,
        sandbox,
      })
      return thread
    },
    async read(threadId) {
      return (await rpc('thread/read', { threadId, includeTurns: true })).thread
    },
    async resume(threadId, cwd, sandbox) {
      await rpc('thread/resume', { threadId, cwd, sandbox })
    },
    async turn(threadId, prompt, used, reply = 'Test turn complete.') {
      if (scripted.has(threadId)) throw new Error('Duplicate concurrent turn')
      if (!Number.isSafeInteger(used) || used < 0) throw new Error('Invalid token count')
      const answer = { prompt, used, reply, received: false }
      scripted.set(threadId, answer)
      // Register before sending. The loopback answer can arrive in the same stdout chunk.
      const done = wait(threadId, 'turn/completed')
      try {
        const [started, turn] = await Promise.all([
          rpc('turn/start', { threadId, input: [{ type: 'text', text: prompt }] }),
          done,
        ])
        if (turn.id !== started.turn.id || turn.status !== 'completed') {
          throw new Error(turn.error?.message ?? 'Unexpected turn completion')
        }
        if (!answer.received) throw new Error('The scripted model request was not received')
        return turn
      } finally {
        pending.get(threadId)?.resolve()
        scripted.delete(threadId)
      }
    },
  }
}
