import test from 'node:test'
import assert from 'node:assert/strict'
import { AsyncService } from '../src/service.js'
import { formatTodoist } from '../src/todoist.js'

class Table {
  constructor() { this.map = new Map() }
  get(key) { return this.map.get(key) }
  async put(key, value) { this.map.set(key, structuredClone(value)) }
  entries() { return [...this.map.entries()][Symbol.iterator]() }
}

class Component {
  constructor() { this.name = 'todoist'; this.owner = 'owner'; this.items = new Map(); this.posts = 0; this.targets = []; this.failAfterPost = false; this.nextId = 1 }
  add(item) { this.items.set(item.key, item) }
  remove(key) { this.items.delete(key) }
  async scan() { return [...this.items.values()].filter(item => item.active !== false).map(item => structuredClone(item)) }
  async get(ref) {
    const item = [...this.items.values()].find(entry => Object.entries(ref).every(([key, value]) => entry.ref[key] === value) && entry.active !== false)
    return item ? structuredClone(item) : null
  }
  async post(item, text, target = 'conversation') {
    this.posts += 1
    this.targets.push(target)
    const id = `out-${this.nextId++}`
    const stored = this.items.get(item.key)
    stored.comments.push({ id, author: 'owner', body: text, at: '2026-12-23T11:00:00.000Z' })
    if (this.failAfterPost) { this.failAfterPost = false; throw new Error('post response lost') }
    return id
  }
}

class Dsh {
  constructor() { this.titles = []; this.calls = []; this.responses = [] }
  async create(title) { this.titles.push(title); return `session-${this.titles.length}` }
  async currentSeq() { return 0 }
  async run(sessionId, requestId, seq, prompt, onAccepted, attachments = []) {
    onAccepted?.()
    this.calls.push({ sessionId, requestId, seq, prompt, attachments })
    const response = this.responses.shift() ?? { text: 'answer' }
    await response.hook?.()
    if (response.throw) throw new Error('worker unavailable')
    return response.text
  }
}

function make(item) {
  const component = new Component()
  const items = new Table()
  const meta = new Table()
  const dsh = new Dsh()
  const service = new AsyncService({ components: [component], items, meta, dsh, createId: (() => { let n = 0; return () => `id-${++n}` })() })
  if (item) component.add(item)
  return { component, items, meta, dsh, service }
}
function task(id = 1) {
  return { key: `todoist:${id}`, ref: { taskId: String(id) }, title: 'Help mom', body: 'Book the van.', url: 'https://todoist.test/' + id, comments: [] }
}
function comment(item, id, body, author = 'owner', target = 'conversation') {
  item.comments.push({ id, author, body, at: `2026-12-23T10:0${id.slice(-1)}:00.000Z`, target, path: target === 'conversation' ? '' : 'src/a.js', line: target === 'conversation' ? null : 12 })
}

test('baseline records existing marked items without running them', async () => {
  const item = task()
  comment(item, 'comment:old', 'Old context')
  const { component, service, meta, dsh } = make(item)
  await service.scan()
  assert.equal(meta.get('baseline:todoist').done, true)
  assert.deepEqual(component.posts, 0)
  assert.deepEqual(dsh.calls, [])
  await service.scan()
  assert.equal(dsh.calls.length, 0)
})

test('a new item runs once and posts its answer to the original task', async () => {
  const { component, items, meta, dsh, service } = make()
  service.instructions = 'Custom worker rule.'
  await service.scan()
  const item = task(2)
  component.add(item)
  await service.scan()
  assert.deepEqual(dsh.titles, ["Todoist: 'Help mom'"])
  assert.match(dsh.calls[0].prompt, /Custom worker rule/)
  assert.match(dsh.calls[0].prompt, /Todoist task/)
  assert.match(dsh.calls[0].prompt, /only your final answer/)
  assert.match(dsh.calls[0].prompt, /Book the van/)
  assert.equal(items.get('todoist:2').pending, null)
  assert.deepEqual(items.get('todoist:2').knownIds, ['out-1'])
  assert.equal(component.posts, 1)
  await service.scan()
  assert.equal(dsh.calls.length, 1)
  assert.equal(component.posts, 1)
})

test('a follow-up comment reuses the same session and request ID is new', async () => {
  const item = task(3)
  const { component, items, dsh, service } = make(item)
  await service.scan()
  comment(item, 'comment:one', 'First question.')
  await service.scan()
  comment(item, 'comment:two', 'Second question.')
  await service.scan()
  assert.equal(dsh.titles.length, 1)
  assert.equal(dsh.calls[0].sessionId, dsh.calls[1].sessionId)
  assert.notEqual(dsh.calls[0].requestId, dsh.calls[1].requestId)
  assert.match(dsh.calls[1].prompt, /Second question/)
  assert.match(dsh.calls[1].prompt, /Todoist task/)
  assert.match(dsh.calls[1].prompt, /Book the van/)
  assert.equal(component.posts, 2)
  assert.equal(items.get('todoist:3').pending, null)
})

test('the first new comment on a baseline task starts its session with task context', async () => {
  const item = task(4)
  comment(item, 'comment:old', 'Old context')
  const { dsh, component, service } = make(item)
  await service.scan()
  comment(item, 'comment:new', 'Please do this today.')
  await service.scan()
  assert.equal(dsh.titles.length, 1)
  assert.match(dsh.calls[0].prompt, /Book the van/)
  assert.match(dsh.calls[0].prompt, /Please do this today/)
  assert.equal(component.posts, 1)
})

test('an unmarked item gets no late reply', async () => {
  const item = task(5)
  const { component, dsh, service } = make(item)
  await service.scan()
  comment(item, 'comment:one', 'Start work.')
  dsh.responses.push({ text: 'answer', hook: () => { item.active = false } })
  await service.scan()
  assert.equal(component.posts, 0)
})

test('a lost post response is recovered without another model call or duplicate', async () => {
  const item = task(6)
  const { component, items, dsh, service } = make(item)
  await service.scan()
  comment(item, 'comment:one', 'Do this.')
  component.format = formatTodoist
  dsh.responses.push({ text: 'See https://example.com/product/1' })
  component.failAfterPost = true
  await service.scan()
  assert.equal(component.posts, 1)
  assert.equal(items.get('todoist:6').pending.delivery, 'See [example.com](https://example.com/product/1)')
  await service.scan()
  assert.equal(component.posts, 1)
  assert.equal(dsh.calls.length, 1)
  assert.equal(items.get('todoist:6').pending, null)
})

test('one failed worker turn posts one failure and clears the pending request', async () => {
  const item = task(7)
  const { component, items, dsh, service } = make(item)
  await service.scan()
  comment(item, 'comment:one', 'Try this.')
  dsh.responses.push({ throw: true })
  await service.scan()
  assert.equal(component.posts, 1)
  assert.equal(items.get('todoist:7').pending, null)
})

test('a later poll answers another task while the first is busy', async () => {
  const { component, service, dsh } = make()
  await service.scan()
  const first = task(10)
  component.add(first)
  const gate = Promise.withResolvers()
  dsh.responses.push({ text: 'Slow answer', hook: () => gate.promise })
  const slow = service.scan()
  await new Promise(resolve => setImmediate(resolve))
  try {
    comment(first, 'comment:2', 'Follow up')
    const second = task(11)
    component.add(second)
    await service.scan()
    assert.equal(second.comments[0]?.body, 'answer')
    assert.equal(dsh.calls.length, 2)
  } finally {
    gate.resolve()
    await slow
  }
  await service.scan()
  assert.equal(dsh.calls.length, 3)
  assert.match(dsh.calls[2].prompt, /Follow up/)
  assert.equal(dsh.calls[2].sessionId, dsh.calls[0].sessionId)
})

test('an attachment-only comment sends its image to the worker', async () => {
  const item = task(8)
  const { component, dsh, service } = make(item)
  component.readAttachments = async attachments => attachments.map(attachment => ({ type: 'image', mediaType: 'image/png', data: 'YWJj', name: attachment.name }))
  await service.scan()
  item.comments.push({
    id: 'comment:file', author: 'owner', body: '', at: '2026-12-23T10:09:00.000Z',
    attachments: [{ id: 'attachment:file', name: 'shot.png', type: 'image/png', bytes: 42, url: 'https://files.todoist.com/shot' }],
  })
  await service.scan()
  assert.equal(dsh.calls.length, 1)
  assert.match(dsh.calls[0].prompt, /\(attachment only\)/)
  assert.match(dsh.calls[0].prompt, /shot\.png/)
  assert.deepEqual(dsh.calls[0].attachments, [{ type: 'image', mediaType: 'image/png', data: 'YWJj', name: 'shot.png' }])
  assert.equal(component.posts, 1)
})

test('an inline PR comment is answered in its review thread', async () => {
  const item = { key: 'github:node7', ref: { repo: 'owner/repo', number: 7, kind: 'pr' }, title: 'Fix startup', body: 'Check it.', url: 'https://github.test/owner/repo/pull/7', comments: [] }
  const { component, dsh, service } = make()
  component.name = 'github'
  const seen = []
  component.acknowledge = async (ref, id) => { seen.push(id); throw new Error('Reaction denied') }
  await service.scan()
  component.add(item)
  await service.scan()
  comment(item, 'review:21', 'What if this throws?', 'owner', 'review:20')
  await service.scan()
  await service.scan()
  assert.deepEqual(seen, [undefined, 'review:21'])
  assert.equal(dsh.titles[0], 'GitHub: repo PR #7')
  assert.equal(dsh.calls[0].sessionId, dsh.calls[1].sessionId)
  assert.equal(component.targets.at(-1), 'review:20')
  assert.match(dsh.calls[1].prompt, /GitHub.*review thread/)
  assert.match(dsh.calls[1].prompt, /inline at src\/a\.js:12/)
})

test('polls both sources every three hours until stopped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { component, service } = make()
  const github = new Component()
  github.name = 'github'
  service.components.push(github)
  const calls = []
  component.scan = async () => { calls.push('todoist'); return [] }
  github.scan = async () => { calls.push('github'); return [] }
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  service.start()
  await tick(2000)
  await tick(10_799_999)
  assert.deepEqual(calls, ['todoist', 'github'])
  await tick(1)
  assert.deepEqual(calls, ['todoist', 'github', 'todoist', 'github'])
  service.stop()
  await tick(10_800_000)
  assert.equal(calls.length, 4)
})
