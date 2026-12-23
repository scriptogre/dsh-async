import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureWorkspace } from '../src/workspace.js'

test('workspace setup returns the workspaceId and renames using workspaceId', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-async-'))
  try {
    const calls = []
    let title = 'async'
    const ctx = { workspaceController: {
      async create({ path }) { calls.push(['create', path]); return { workspace: { workspaceId: 'w1', path, title } } },
      async rename({ workspaceId, title: next }) { calls.push(['rename', workspaceId, next]); title = next; return { workspace: { workspaceId, title, path: dir } } },
    } }
    const id = await ensureWorkspace(ctx, 'Async', console, dir)
    assert.equal(id, 'w1')
    assert.deepEqual(calls, [['create', dir], ['rename', 'w1', 'Async']])
  } finally { await rm(dir, { recursive: true, force: true }) }
})