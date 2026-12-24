import test from 'node:test'
import assert from 'node:assert/strict'
import { createDsh, extractResult, formatAnswer, FAILURE_REPLY } from '../src/dsh.js'

const event = (seq, type, data) => ({ seq, type, data })
const final = value => [
  event(0, 'turn/start', { turn: 1 }),
  event(1, 'assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'text', text: value }] } }),
  event(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
]

test('extracts the final answer only after a completed turn', () => {
  assert.equal(extractResult(final('Done.'), 0), 'Done.')
  assert.equal(extractResult(final('Done.'), 3), null)
  assert.equal(extractResult([event(0, 'turn/start', { turn: 1 }), event(1, 'turn/end', { turn: 1, reason: { kind: 'error' } })], 0), FAILURE_REPLY)
})

test('formats text without a DSH prefix', () => {
  assert.equal(formatAnswer('  something  '), 'something')
  assert.equal(formatAnswer('DSH: already'), 'already')
  assert.equal(formatAnswer('   '), FAILURE_REPLY)
})

test('creates a regular session with the selected chat preset', async () => {
  let request
  const dsh = createDsh({ sessionController: {
    async create(input) { request = input; return input },
    async rename() {},
  } }, { workspaceId: 'private', preset: 'ptc' })
  await dsh.create('Todoist')
  assert.equal(request.agentPreset, 'ptc')
  assert.equal(request.workspaceId, 'private')
})

test('run selects the configured model before prompting and waits for the answer', async () => {
  const calls = []
  const events = final('Done.')
  const ctx = {
    sessionController: {
      async selectModel(request) { calls.push(['model', request]) },
      async prompt(request) { calls.push(['prompt', request]) },
    },
    agents: {
      get() { return {
        whenIdle: async () => {},
        cancel() {},
        session: { snapshotEvents: () => events },
      } },
    },
  }
  const dsh = createDsh(ctx, { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high', timeoutMs: 50 })
  const result = await dsh.run('session-1', 'request-1', 0, 'Do it.', () => calls.push(['seen']))
  assert.equal(result, 'Done.')
  assert.equal(calls[0][0], 'model')
  assert.equal(calls[0][1].reasoningEffort, 'high')
  assert.equal(calls[1][0], 'prompt')
  assert.equal(calls[2][0], 'seen')
})

test('run sends image parts with the prompt', async () => {
  const calls = []
  const events = final('Done.')
  const ctx = {
    sessionController: {
      async selectModel(request) { assert.equal(request.reasoningEffort, 'xhigh') },
      async prompt(request) { calls.push(request) },
    },
    agents: { get() { return { whenIdle: async () => {}, cancel() {}, session: { snapshotEvents: () => events } } } },
  }
  const dsh = createDsh(ctx, { provider: 'openai-codex', model: 'gpt-6.3-astra', timeoutMs: 50 })
  const image = { type: 'image', mediaType: 'image/png', data: 'YWJj', name: 'shot.png' }
  await dsh.run('session-1', 'request-1', 0, 'See the screenshot.', () => {}, [image])
  assert.deepEqual(calls[0].content, [{ type: 'text', text: 'See the screenshot.' }, image])
})
