import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { installScratch } from '../src/scratch.js'

test('each run gets its own scratch grant and removes only its own files', async t => {
  const grants = new Map()
  const hooks = {}
  let context, dispose
  installScratch({
    on(event, handler) { hooks[event] = handler },
    effect(start) { dispose = start() },
    systemPrompt: { context(entry) { context = entry }, getContextOrder: () => 10 },
    sandboxPolicy: {
      registerWritableRoot(session, path) {
        grants.set(session, path)
        return () => grants.delete(session)
      },
    },
  })
  t.after(() => dispose())
  const a = { session: {} }, b = { session: {} }
  const start = agent => hooks['agent/pre-step']({ agent }, () => {})
  await start(a)
  await start(b)
  const path = grants.get(a.session)
  const other = grants.get(b.session)
  assert.notEqual(path, other)
  assert.ok(context.text({ agent: a }).includes(path))
  writeFileSync(join(path, 'experiment'), 'temporary')
  await start(a)
  assert.equal(grants.get(a.session), path)
  await hooks['agent/status']({ agent: a, status: 'idle' })
  assert.equal(existsSync(path), false)
  assert.equal(grants.has(a.session), false)
  assert.ok(existsSync(other))
  await start(a)
  assert.notEqual(grants.get(a.session), path)
  await dispose()
  assert.equal(grants.size, 0)
  assert.equal(existsSync(other), false)
})
