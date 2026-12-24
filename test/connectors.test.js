import test from 'node:test'
import assert from 'node:assert/strict'
import { createGitHub } from '../src/github.js'
import { createTodoist, formatTodoist } from '../src/todoist.js'

test('Todoist shortens bare links without changing labels or code', () => {
  const text = 'See https://www.vinted.ro/items/123?x=1&y=2. [OLX offer](https://olx.ro/abc)\n`https://test.ro`'
  const expected = 'See [vinted.ro](https://www.vinted.ro/items/123?x=1&y=2). [OLX offer](https://olx.ro/abc)\n`https://test.ro`'
  assert.equal(formatTodoist(text), expected)
  assert.equal(formatTodoist(expected), expected)
  assert.equal(formatTodoist('https://example.org/a_(b)'), '[example.org](https://example.org/a_(b))')
  assert.equal(formatTodoist('```\nhttps://example.org/path\n```'), '```\nhttps://example.org/path\n```')
})

test('Todoist component filters private marked tasks and posts to the same task', async () => {
  const tasks = [
    { id: '1', content: 'Private', description: 'Do it', projectId: 'p1', labels: ['dsh'], addedByUid: 'owner' },
    { id: '2', content: 'Shared', description: 'Do it', projectId: 'p2', labels: ['dsh'], addedByUid: 'owner' },
  ]
  const projects = [{ id: 'p1', isShared: false }, { id: 'p2', isShared: true }]
  let posted
  const run = async (file, args) => {
    const command = args.join(' ')
    if (command === 'project list --all --full --json') return JSON.stringify({ results: projects })
    if (command.startsWith('task list --label dsh')) return JSON.stringify({ results: tasks })
    if (command.startsWith('comment list id:1')) return JSON.stringify({ results: [
      { id: 'c1', postedUid: 'owner', content: 'Need help', postedAt: '2026-12-23T09:00:00Z' },
      { id: 'c2', postedUid: 'owner', content: '', postedAt: '2026-12-23T09:05:00Z', fileAttachment: { resourceType: 'image', fileName: 'shot.png', fileSize: 42, fileType: 'image/png', fileUrl: 'https://files.todoist.com/shot' } },
    ] })
    if (command === 'attachment view https://files.todoist.com/shot --json') return JSON.stringify({ fileName: 'shot.png', fileSize: 42, contentType: 'image/png', contentCategory: 'image', encoding: 'base64', content: 'YWJj' })
    if (command.startsWith('comment add id:1')) { posted = args; return JSON.stringify({ id: 'c2' }) }
    throw new Error('unexpected: ' + command)
  }
  const connector = createTodoist({ ownerId: 'owner', label: 'dsh', run })
  const items = await connector.scan()
  assert.equal(items.length, 1)
  assert.equal(items[0].key, 'todoist:1')
  assert.equal(items[0].comments[0].id, 'comment:c1')
  assert.equal(items[0].comments[1].body, '')
  assert.equal(items[0].comments[1].attachments[0].name, 'shot.png')
  const parts = await connector.readAttachments(items[0].comments[1].attachments)
  assert.deepEqual(parts, [{ type: 'image', mediaType: 'image/png', data: 'YWJj', name: 'shot.png' }])
  const id = await connector.post(items[0], 'DSH: reply')
  assert.equal(id, 'comment:c2')
  assert.ok(posted.includes('--content'))
  assert.ok(posted.includes('DSH: reply'))
  assert.ok(posted.includes('--notify'))
  assert.ok(posted.includes('me'))
  assert.ok(!posted.includes('--no-notify'))
})

test('Todoist keeps text after a failed attachment without exposing command errors', async () => {
  const run = async (_, args) => {
    if (args[2] === 'bad') throw new Error('private command details')
    return JSON.stringify({ content: 'Notes' })
  }
  const parts = await createTodoist({ run }).readAttachments([{ name: 'photo', url: 'bad' }, { name: 'notes', url: 'good' }])
  assert.match(parts[0].text, /photo could not be loaded/)
  assert.doesNotMatch(parts[0].text, /private command details/)
  assert.match(parts[1].text, /Notes/)
})

test('GitHub component reads owned PR conversation comments and replies there', async () => {
  const issue = {
    node_id: 'ISSUE7', number: 7, title: 'Fix startup', body: 'Check it.', state: 'open',
    user: { login: 'owner' }, html_url: 'https://github.com/owner/repo/pull/7',
    repository_url: 'https://api.github.com/repos/owner/repo', labels: ['dsh'], pull_request: {},
  }
  const calls = []
  const run = async (command, args) => {
    assert.equal(command, 'gh')
    calls.push(args)
    const text = args.join(' ')
    if (text === 'api user --jq .login') return 'owner\n'
    if (text.includes('search/issues')) return JSON.stringify([{ incomplete_results: false, items: [issue] }])
    if (text.includes('/issues/7/comments') && !args.includes('POST')) return JSON.stringify([[{ id: 1, user: { login: 'owner' }, body: 'Question', created_at: '2026-12-23T09:00:00Z' }]])
    if (text.includes('/pulls/7/comments') && !args.includes('POST')) return JSON.stringify([[{ id: 20, in_reply_to_id: null, user: { login: 'owner' }, body: 'Inline question', path: 'src/a.js', line: 12, created_at: '2026-12-23T09:10:00Z' }]])
    if (text === 'api repos/owner/repo/issues/7') return JSON.stringify(issue)
    if (args.includes('POST')) return JSON.stringify({ id: 99 })
    throw new Error('unexpected: ' + text)
  }
  const connector = createGitHub({ owner: 'owner', label: 'dsh', run })
  const items = await connector.scan()
  assert.equal(items.length, 1)
  assert.equal(items[0].key, 'github:ISSUE7')
  assert.deepEqual(items[0].ref, { repo: 'owner/repo', number: 7, kind: 'pr' })
  assert.equal(items[0].comments[0].body, 'Question')
  assert.equal(items[0].comments[1].target, 'review:20')
  const id = await connector.post(items[0], 'DSH: answer')
  assert.equal(id, 'issue:99')
  assert.ok(calls.at(-1).includes('repos/owner/repo/issues/7/comments'))
  assert.ok(calls.at(-1).includes('body=DSH: answer'))
  const inlineId = await connector.post(items[0], 'DSH: inline answer', 'review:20')
  assert.equal(inlineId, 'review:99')
  assert.ok(calls.at(-1).includes('repos/owner/repo/pulls/7/comments/20/replies'))
})

test('GitHub puts eyes on the issue, discussion comment or exact inline comment', async () => {
  const calls = []
  const github = createGitHub({ run: async (_, args) => { calls.push(args.join(' ')); return '{}' } })
  const ref = { repo: 'owner/repo', number: 7 }
  await github.acknowledge(ref)
  await github.acknowledge(ref, 'issue:8')
  await github.acknowledge(ref, 'review:9')
  assert.deepEqual(calls, [
    'api -X POST repos/owner/repo/issues/7/reactions -f content=eyes',
    'api -X POST repos/owner/repo/issues/comments/8/reactions -f content=eyes',
    'api -X POST repos/owner/repo/pulls/comments/9/reactions -f content=eyes',
  ])
})
