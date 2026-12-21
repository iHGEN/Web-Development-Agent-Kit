// Disposable integration fixture. No command, path or code comes from the model.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from 'node:fs'
import { createInterface } from 'node:readline'

const tool = {
  name: 'clamp',
  description: 'Fix the final score in the disposable GameHub fixture.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}
const sum = 'points.reduce((total, delta) => total + delta, 0)'
const starter = `export function score(points) {\n  return ${sum}\n}\n`
function clamp() {
  if (realpathSync('.') !== process.argv[2]) throw new Error('Wrong fixture project')
  const file = 'score.mjs'
  if (!lstatSync(file).isFile()) throw new Error('Expected a regular score.mjs')
  // Validate and update the same file descriptor. Never truncate another path.
  const fd = openSync(file, constants.O_RDWR | constants.O_NOFOLLOW)
  try {
    if (fstatSync(fd).nlink !== 1 || readFileSync(fd, 'utf8') !== starter) {
      throw new Error('Expected the original disposable score.mjs')
    }
    const fixed = starter.replace(sum, `Math.max(0, ${sum})`)
    if (writeSync(fd, fixed, 0) !== fixed.length) throw new Error('Incomplete fixture edit')
  } finally {
    closeSync(fd)
  }
  return { content: [{ type: 'text', text: 'Clamped the fixture score.mjs' }] }
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id == null) continue
  const reply = { jsonrpc: '2.0', id }
  try {
    if (method === 'initialize') {
      reply.result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture-score', version: '1' },
      }
    } else if (method === 'tools/list') reply.result = { tools: [tool] }
    else if (method === 'ping') reply.result = {}
    else if (
      method === 'tools/call' &&
      params.name === tool.name &&
      !Object.keys(params.arguments ?? {}).length
    ) {
      reply.result = clamp()
    } else reply.error = { code: -32601, message: 'Unsupported fixture request' }
  } catch (err) {
    reply.error = { code: -32603, message: err.message }
  }
  console.log(JSON.stringify(reply))
}
