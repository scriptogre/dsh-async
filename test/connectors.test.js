import test from 'node:test'
import assert from 'node:assert/strict'
import { createGitHubConnector, createTodoistConnector, normalizeTodoistTask } from '../src/connectors.js'

test('Todoist eligibility requires an unshared project and the dsh label', () => {
  const task = { id: '1', projectId: 'p', labels: ['dsh'] }
  assert.equal(normalizeTodoistTask(task, { isShared: false }, 'dsh'), true)
  assert.equal(normalizeTodoistTask(task, { isShared: true }, 'dsh'), false)
  assert.equal(normalizeTodoistTask({ ...task, labels: ['other'] }, { isShared: false }, 'dsh'), false)
  assert.equal(normalizeTodoistTask({ ...task, completedAt: '2026-12-23' }, { isShared: false }, 'dsh'), false)
})

test('GitHub returns conversation and inline review comments with the root thread', async () => {
  const issue = { node_id: 'ISSUE7', number: 7, title: 'Fix startup', body: 'Please check.', state: 'open', user: { login: 'owner' }, html_url: 'https://github.com/owner/repo/pull/7', repository_url: 'https://api.github.com/repos/owner/repo', labels: [{ name: 'dsh' }], pull_request: {} }
  const events = [{ event: 'labeled', label: { name: 'dsh' }, actor: { login: 'owner' }, created_at: '2026-12-23T09:00:00Z' }]
  const conversation = [{ id: 1, user: { login: 'owner' }, body: 'A question.', created_at: '2026-12-23T09:10:00Z', html_url: 'u1' }]
  const review = [
    { id: 10, in_reply_to_id: null, user: { login: 'owner' }, body: 'Root question.', path: 'src/a.js', line: 3, created_at: '2026-12-23T09:20:00Z', html_url: 'r1' },
    { id: 11, in_reply_to_id: 10, user: { login: 'owner' }, body: 'A reply.', path: 'src/a.js', line: 3, created_at: '2026-12-23T09:30:00Z', html_url: 'r2' },
  ]
  const calls = []
  const runCommand = async (command, args, options) => {
    assert.equal(command, 'gh')
    calls.push({ args, options })
    const text = args.join(' ')
    if (text === 'api user --jq .login') return { stdout: 'owner\n', stderr: '' }
    if (args.includes('POST')) return { stdout: JSON.stringify({ id: 99 }), stderr: '' }
    if (text.includes('search/issues')) return { stdout: JSON.stringify([{ incomplete_results: false, items: [{ node_id: 'ISSUE7', number: 7, repository_url: issue.repository_url }] }]), stderr: '' }
    if (text.includes('/issues/7/events')) return { stdout: JSON.stringify([events]), stderr: '' }
    if (text.includes('/issues/7/comments')) return { stdout: JSON.stringify([conversation]), stderr: '' }
    if (text.includes('/pulls/7/comments')) return { stdout: JSON.stringify([review]), stderr: '' }
    if (text.includes('repos/owner/repo/issues/7') && args[1] === 'repos/owner/repo/issues/7') return { stdout: JSON.stringify(issue), stderr: '' }
    if (args.includes('POST')) return { stdout: JSON.stringify({ id: 99 }), stderr: '' }
    throw new Error('unexpected call ' + text)
  }
  const connector = createGitHubConnector({ owner: 'owner', label: 'dsh' }, { runCommand })
  const result = await connector.listMarked()
  assert.equal(result.items.length, 1)
  assert.deepEqual(result.items[0].comments.map(c => [c.id, c.target]), [
    ['issue:1', { kind: 'github-conversation' }],
    ['review:10', { kind: 'github-review', rootId: '10' }],
    ['review:11', { kind: 'github-review', rootId: '10' }],
  ])
  const id = await connector.deliver(result.items[0], { kind: 'github-review', rootId: '10' }, 'DSH: answer')
  assert.equal(id, 'review:99')
  const post = calls.at(-1)
  assert.ok(post.args.includes('repos/owner/repo/pulls/7/comments/10/replies'))
  assert.equal(post.options.input, JSON.stringify({ body: 'DSH: answer' }))
})

test('GitHub ignores a dsh label applied by another user', async () => {
  const issue = { node_id: 'ISSUE8', number: 8, title: 'Other label', body: '', state: 'open', user: { login: 'owner' }, html_url: 'https://github.com/owner/repo/issues/8', labels: [{ name: 'dsh' }] }
  const events = [{ event: 'labeled', label: { name: 'dsh' }, actor: { login: 'someone-else' }, created_at: '2026-12-23T09:00:00Z' }]
  const runCommand = async (command, args) => {
    const text = args.join(' ')
    if (text === 'api user --jq .login') return { stdout: 'owner\n', stderr: '' }
    if (text.includes('/issues/8/events')) return { stdout: JSON.stringify([events]), stderr: '' }
    if (args[1] === 'repos/owner/repo/issues/8') return { stdout: JSON.stringify(issue), stderr: '' }
    throw new Error('unexpected call ' + text)
  }
  const connector = createGitHubConnector({ owner: 'owner', label: 'dsh' }, { runCommand })
  const result = await connector.getItem({ repo: 'owner/repo', number: 8 })
  assert.equal(result.active, false)
})

test('Todoist filters shared tasks and comments by the configured owner', async () => {
  const tasks = [
    { id: '1', content: 'Private', description: 'Do it', projectId: 'p1', labels: ['dsh'], addedByUid: 'owner' },
    { id: '2', content: 'Shared', description: 'Do it', projectId: 'p2', labels: ['dsh'], addedByUid: 'owner' },
  ]
  const projects = [{ id: 'p1', name: 'Personal', isShared: false }, { id: 'p2', name: 'Home', isShared: true }]
  let deliveredInput = ''
  const runCommand = async (command, args, options) => {
    const text = args.join(' ')
    if (text === 'project list --all --full --json') return { stdout: JSON.stringify({ results: projects }), stderr: '' }
    if (text.startsWith('task list --label dsh')) return { stdout: JSON.stringify({ results: tasks }), stderr: '' }
    if (text.startsWith('comment list id:1')) return { stdout: JSON.stringify({ results: [{ id: 'c1', postedUid: 'owner', content: 'Need help', postedAt: '2026-12-23T09:00:00Z' }, { id: 'c2', postedUid: 'other', content: 'Not mine', postedAt: '2026-12-23T09:01:00Z' }] }), stderr: '' }
    if (text.startsWith('comment add id:1')) { deliveredInput = options.input; return { stdout: JSON.stringify({ id: 'c3' }), stderr: '' } }
    throw new Error('unexpected call ' + text)
  }
  const connector = createTodoistConnector({ ownerId: 'owner', label: 'dsh', helperPath: '/helper' }, { runCommand })
  const result = await connector.listMarked()
  assert.equal(result.items.length, 1)
  assert.deepEqual(result.items[0].comments.map(c => c.id), ['comment:c1', 'comment:c2'])
  const id = await connector.deliver(result.items[0], { kind: 'todoist' }, 'DSH: reply')
  assert.equal(id, 'comment:c3')
  assert.equal(deliveredInput, 'DSH: reply')
})
