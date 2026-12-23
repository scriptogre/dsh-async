import test from 'node:test'
import assert from 'node:assert/strict'
import { extractTurnResult, formatAnswer } from '../src/sessions.js'

function event(seq, type, data) { return { seq, type, data } }
function turn({ end = { kind: 'completed' }, final = 'The answer.' } = {}) {
  const events = [
    event(0, 'turn/start', { turn: 1 }),
    event(1, 'user/message', { source: { kind: 'user', rpcId: 'request-1' }, content: [{ type: 'text', text: 'Do it.' }] }),
  ]
  if (final !== null) events.push(event(2, 'assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'Working...' }, { type: 'tool-call', toolName: 'web_search' }] } }))
  if (final !== null) events.push(event(3, 'assistant/message', { turn: 1, step: 2, message: { content: [{ type: 'text', text: final }] } }))
  if (end) events.push(event(4, 'turn/end', { turn: 1, reason: end }))
  return events
}

test('extracts the last final assistant text for the matching request', () => {
  assert.deepEqual(extractTurnResult(turn(), 'request-1'), { kind: 'ok', text: 'The answer.' })
  assert.deepEqual(extractTurnResult(turn(), 'other'), { kind: 'pending' })
})

test('an unfinished turn is pending, not an answer', () => {
  assert.deepEqual(extractTurnResult(turn({ end: null }), 'request-1'), { kind: 'pending' })
})

test('failed and interrupted turns become concise failures', () => {
  assert.equal(extractTurnResult(turn({ end: { kind: 'error', error: {} } }), 'request-1').kind, 'error')
  assert.equal(extractTurnResult(turn({ end: { kind: 'interrupted' } }), 'request-1').kind, 'error')
})

test('answers always have exactly one DSH prefix', () => {
  assert.equal(formatAnswer('  two words  '), 'DSH: two words')
  assert.equal(formatAnswer('DSH: already marked'), 'DSH: already marked')
  assert.equal(formatAnswer('dsh: lower case'), 'DSH: lower case')
  assert.equal(formatAnswer('   '), null)
})
