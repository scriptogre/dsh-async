import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { Readable } from 'node:stream'
import { handleTodoist } from '../src/todoist-hook.js'

const payload = JSON.stringify({ event_name: 'note:added', user_id: '42', event_data: { content: 'Bună!' } })

async function deliver(body, signed = body, secret = 'test') {
  const events = []
  const ctx = {
    credentials: { resolve: () => ({ value: secret }) },
    webhookRuntime: { dispatch: event => events.push(event) },
  }
  const req = Readable.from([Buffer.from(body)])
  req.method = 'POST'
  req.headers = {
    'x-todoist-delivery-id': '42',
    'x-todoist-hmac-sha256': createHmac('sha256', 'test').update(signed).digest('base64'),
  }
  const res = { writeHead: status => ({ end: () => { res.status = status } }) }
  await handleTodoist(ctx, req, res)
  return { status: res.status, events }
}

test('a signed Todoist delivery forwards only the wakeup metadata', async () => {
  const { status, events } = await deliver(payload)
  assert.equal(status, 200)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'todoist')
  assert.deepEqual(events[0].event, { name: 'note:added', userId: '42' })
})

test('Todoist rejects changed bytes, missing credentials and malformed or oversized bodies', async () => {
  assert.deepEqual(await deliver(payload + ' ', payload), { status: 401, events: [] })
  assert.deepEqual(await deliver(payload, payload, ''), { status: 503, events: [] })
  assert.deepEqual(await deliver('{'), { status: 400, events: [] })
  assert.deepEqual(await deliver('x'.repeat(1048577)), { status: 413, events: [] })
})
