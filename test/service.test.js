import test from 'node:test'
import assert from 'node:assert/strict'
import { AsyncService } from '../src/service.js'

class Table {
  constructor() { this.map = new Map() }
  get(key) { return this.map.get(key) }
  async put(key, value) { this.map.set(key, structuredClone(value)) }
  entries() { return [...this.map.entries()][Symbol.iterator]() }
}

class FakeConnector {
  constructor(source) { this.source = source; this.owner = 'owner'; this.items = new Map(); this.posted = []; this.deliverCalls = 0; this.failAfterPost = false; this.nextId = 1 }
  clone(item) { return structuredClone(item) }
  add(item) { this.items.set(item.key, item) }
  remove(key) { this.items.delete(key) }
  comment(item, comment) { item.comments.push({ author: 'owner', createdAt: '2026-12-23T10:00:00.000Z', kind: 'conversation', target: this.source === 'todoist' ? { kind: 'todoist' } : { kind: 'conversation' }, ...comment }); item.comments.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))) }
  async listMarked() { const items = [...this.items.values()].filter(item => item.active !== false); return { items: items.map(item => this.clone(item)), activeKeys: items.map(item => item.key) } }
  async getItem(ref) {
    const item = [...this.items.values()].find(entry =>
      this.source === 'todoist' ? entry.ref.taskId === ref.taskId : entry.ref.repo === ref.repo && entry.ref.number === ref.number)
    if (!item || item.active === false) return { active: false, item: null }
    return { active: true, item: this.clone(item) }
  }
  async deliver(item, target, text) {
    this.deliverCalls += 1
    const id = `out-${this.nextId++}`
    const comment = { id, author: 'owner', body: text, createdAt: '2026-12-23T11:00:00.000Z', kind: target.kind === 'github-review' ? 'review' : 'conversation', target }
    item.comments.push(comment)
    this.posted.push({ item, target, text, id })
    const stored = this.items.get(item.key)
    stored.comments.push(structuredClone(comment))
    if (this.failAfterPost) { this.failAfterPost = false; throw new Error('network lost after post') }
    return id
  }
}

class FakeSessions {
  constructor() { this.createTitles = []; this.submits = []; this.completes = []; this.responses = [] }
  async create(title) { this.createTitles.push(title); return `session-${this.createTitles.length}` }
  async currentSeq() { return 0 }
  async submit(sessionId, requestId, prompt) { this.submits.push({ sessionId, requestId, prompt }) }
  async complete(sessionId, requestId, fromSeq, prompt) {
    this.completes.push({ sessionId, requestId, fromSeq, prompt })
    const response = this.responses.shift() ?? { kind: 'ok', text: 'answer' }
    response.hook?.()
    return response
  }
}

function todoItem(id, overrides = {}) {
  return { key: `todoist:${id}`, source: 'todoist', ref: { taskId: String(id) }, title: 'Help mom', description: 'Book the van for Tuesday.', url: 'https://todoist.test/task/' + id, comments: [], ...overrides }
}

function makeService(connector) {
  const items = new Table()
  const meta = new Table()
  const sessions = new FakeSessions()
  const service = new AsyncService({ connectors: [connector], items, meta, sessions, now: () => new Date('2026-12-23T12:00:00.000Z'), createId: (() => { let n = 0; return () => `id-${++n}` })() })
  return { service, items, meta, sessions }
}

test('baseline records existing marked items without calling the model or posting', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(1)
  connector.comment(item, { id: 'comment:old', body: 'Old context', createdAt: '2026-12-23T09:00:00.000Z' })
  connector.add(item)
  const { service, items, meta, sessions } = makeService(connector)
  await service.scan()
  assert.equal(meta.get('baseline:todoist').done, true)
  assert.deepEqual([...items.get('todoist:1').knownIds], ['comment:old'])
  assert.equal(items.get('todoist:1').settled, true)
  assert.equal(sessions.createTitles.length, 0)
  assert.equal(connector.posted.length, 0)
  await service.scan()
  assert.equal(sessions.submits.length, 0)
})

test('a new comment starts one named session and returns the answer to the original task', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(2)
  connector.add(item)
  const { service, items, sessions } = makeService(connector)
  await service.scan()
  connector.comment(item, { id: 'comment:new', body: 'Find a cheaper van.' })
  await service.scan()
  assert.deepEqual(sessions.createTitles, ["Todoist: 'Help mom'"])
  assert.equal(sessions.submits.length, 1)
  assert.match(sessions.submits[0].prompt, /Book the van for Tuesday/)
  assert.match(sessions.submits[0].prompt, /Find a cheaper van/)
  assert.deepEqual(connector.posted.map(p => [p.target.kind, p.text]), [['todoist', 'DSH: answer']])
  assert.deepEqual(items.get('todoist:2').knownIds, ['comment:new', 'out-1'])
  await service.scan()
  assert.equal(sessions.createTitles.length, 1)
  assert.equal(sessions.submits.length, 1)
  assert.equal(connector.posted.length, 1)
})

test('follow-up comments reuse the same session and request context', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(3)
  connector.add(item)
  const { service, sessions } = makeService(connector)
  await service.scan()
  connector.comment(item, { id: 'comment:one', body: 'First question.' })
  await service.scan()
  connector.comment(item, { id: 'comment:two', body: 'Now check Tuesday only.', createdAt: '2026-12-23T10:05:00.000Z' })
  await service.scan()
  assert.equal(sessions.createTitles.length, 1)
  assert.equal(sessions.submits.length, 2)
  assert.equal(sessions.submits[0].sessionId, sessions.submits[1].sessionId)
  assert.notEqual(sessions.submits[0].requestId, sessions.submits[1].requestId)
  assert.match(sessions.submits[1].prompt, /Tuesday only/)
  assert.equal(connector.posted.length, 2)
  assert.deepEqual(connector.posted.map(p => p.target.kind), ['todoist', 'todoist'])
})

test('a new item runs once with its task context and later comments continue it', async () => {
  const connector = new FakeConnector('todoist')
  const { service, sessions } = makeService(connector)
  await service.scan()
  const item = todoItem(4, { title: 'Find a gift', description: 'Find the best price.' })
  connector.add(item)
  await service.scan()
  assert.equal(sessions.createTitles[0], "Todoist: 'Find a gift'")
  assert.match(sessions.submits[0].prompt, /best price/)
  connector.comment(item, { id: 'comment:four', body: 'Keep it under 100.' })
  await service.scan()
  assert.equal(sessions.createTitles.length, 1)
  assert.equal(sessions.submits.length, 2)
})

test('inline PR comments reply in the same review thread', async () => {
  const connector = new FakeConnector('github')
  connector.owner = 'owner'
  const item = { key: 'github:node-7', source: 'github', ref: { repo: 'owner/dotfiles', number: 7, kind: 'pr' }, title: 'Fix startup', description: 'Check the startup path.', url: 'https://github.test/owner/dotfiles/pull/7', comments: [] }
  connector.add(item)
  const { service, sessions } = makeService(connector)
  await service.scan()
  connector.comment(item, { id: 'review:20', body: 'What if this throws?', kind: 'review', target: { kind: 'github-review', rootId: '20' }, path: 'src/main.js', line: 12 })
  await service.scan()
  assert.equal(sessions.createTitles[0], 'GitHub: dotfiles PR #7')
  assert.deepEqual(connector.posted.at(-1).target, { kind: 'github-review', rootId: '20' })
  assert.match(sessions.submits[0].prompt, /src\/main\.js:12/)
})

test('an unmarked item is paused and gets no late answer; re-labelling starts a new request', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(5)
  connector.add(item)
  const { service, sessions } = makeService(connector)
  await service.scan()
  connector.comment(item, { id: 'comment:five', body: 'Do this.' })
  await service.scan()
  assert.equal(connector.posted.length, 1)
  connector.remove('todoist:5')
  await service.scan()
  connector.add(item)
  connector.comment(item, { id: 'comment:six', body: 'Do it again.', createdAt: '2026-12-23T10:10:00.000Z' })
  await service.scan()
  assert.equal(sessions.submits.length, 2)
  assert.match(sessions.submits[1].prompt, /marked this item again/)
  assert.equal(connector.posted.length, 2)
})

test('a failed post is recovered from the original thread without a second model call or duplicate', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(6)
  connector.add(item)
  const { service, sessions, items } = makeService(connector)
  await service.scan()
  connector.comment(item, { id: 'comment:six', body: 'This should survive a dropped response.' })
  connector.failAfterPost = true
  await service.scan()
  assert.equal(connector.deliverCalls, 1)
  assert.equal(connector.posted.length, 1)
  assert.ok(items.get('todoist:6').pending.delivery)
  await service.scan()
  assert.equal(connector.deliverCalls, 1)
  assert.equal(connector.posted.length, 1)
  assert.equal(sessions.submits.length, 1)
  assert.equal(items.get('todoist:6').pending, null)
})

test('a failed turn posts one concise failure instead of retrying forever', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(7)
  connector.add(item)
  const { service, sessions, items } = makeService(connector)
  await service.scan()
  sessions.responses.push({ kind: 'error', reason: 'error' })
  connector.comment(item, { id: 'comment:seven', body: 'Try this.' })
  await service.scan()
  assert.deepEqual(connector.posted.map(p => p.text), ["DSH: I couldn't finish this request. Reply here to try again."])
  assert.equal(items.get('todoist:7').pending, null)
  await service.scan()
  assert.equal(connector.posted.length, 1)
})

test('an unmarked task receives no answer if its label disappears while work is running', async () => {
  const connector = new FakeConnector('todoist')
  const item = todoItem(8)
  connector.add(item)
  const { service, sessions } = makeService(connector)
  await service.scan()
  sessions.responses.push({ kind: 'ok', text: 'This answer must not be published after unlabelling.', hook: () => { item.active = false } })
  connector.comment(item, { id: 'comment:eight', body: 'Start work.' })
  await service.scan()
  assert.equal(connector.posted.length, 0)
})
