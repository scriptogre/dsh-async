import { homedir } from 'node:os'
import { join } from 'node:path'
import { CommandError, runCommand } from './runner.js'

const DEFAULT_TODOIST_HELPER = join(homedir(), '.agents', 'skills', 'managing-tasks', 'scripts', 'managing-tasks')

function results(value) {
  if (Array.isArray(value)) return value
  return value?.results ?? value?.items ?? value?.comments ?? []
}

function cleanText(value) {
  return typeof value === 'string' ? value : ''
}

async function mapLimit(values, limit, fn) {
  const output = new Array(values.length)
  let next = 0
  async function worker() {
    while (next < values.length) {
      const index = next++
      output[index] = await fn(values[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker))
  return output
}

export function normalizeTodoistTask(task, project, label = 'dsh') {
  if (!task || task.isDeleted || task.checked || task.completedAt) return false
  if (!project || project.isShared || project.isDeleted || project.isArchived) return false
  if (!Array.isArray(task.labels) || !task.labels.includes(label)) return false
  return Boolean(task.id && task.projectId)
}

export function createTodoistConnector(options, deps = {}) {
  const run = deps.runCommand ?? runCommand
  const helper = options.helperPath ?? DEFAULT_TODOIST_HELPER
  const owner = String(options.ownerId)
  const label = options.label ?? 'dsh'
  async function json(args, input) {
    const { stdout } = await run(helper, args, { input, timeoutMs: 45000 })
    try { return JSON.parse(stdout) } catch { throw new Error('Todoist returned invalid JSON') }
  }
  async function projectsById() {
    const payload = await json(['project', 'list', '--all', '--full', '--json'])
    return new Map(results(payload).map(p => [String(p.id), p]))
  }
  function normalizeComment(task, c) {
    return {
      id: `comment:${c.id}`,
      author: String(c.postedUid ?? ''),
      body: cleanText(c.content),
      createdAt: c.postedAt ?? '',
      url: task.url ?? '',
      kind: 'conversation',
      target: { kind: 'todoist' },
    }
  }
  async function comments(task) {
    const payload = await json(['comment', 'list', `id:${task.id}`, '--all', '--full', '--json'])
    return results(payload)
      .filter(c => !c.isDeleted)
      .map(c => normalizeComment(task, c))
      .filter(c => c.body.trim().length > 0)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  }
  async function buildItem(task) {
    return {
      key: `todoist:${task.id}`,
      source: 'todoist',
      ref: { taskId: String(task.id) },
      title: cleanText(task.content),
      description: cleanText(task.description),
      url: cleanText(task.url),
      comments: await comments(task),
    }
  }
  return {
    source: 'todoist',
    owner,
    async listMarked() {
      const [taskPayload, projects] = await Promise.all([
        json(['task', 'list', '--label', label, '--all', '--full', '--json']),
        projectsById(),
      ])
      const eligible = results(taskPayload).filter(task => {
        const project = projects.get(String(task.projectId))
        return String(task.addedByUid ?? '') === owner && normalizeTodoistTask(task, project, label)
      })
      const items = await mapLimit(eligible, 4, buildItem)
      return { items, activeKeys: items.map(item => item.key) }
    },
    async getItem(ref) {
      try {
        let task = await json(['task', 'view', `id:${ref.taskId}`, '--full', '--json'])
        if (task?.task) task = task.task
        const projects = await projectsById()
        if (String(task?.addedByUid ?? '') !== owner || !normalizeTodoistTask(task, projects.get(String(task.projectId)), label)) {
          return { active: false, item: null }
        }
        return { active: true, item: await buildItem(task) }
      } catch (error) {
        if (error instanceof CommandError && /(not found|404)/i.test(error.stderr)) return { active: false, item: null }
        throw error
      }
    },
    async deliver(item, target, text) {
      const payload = await json(['comment', 'add', `id:${item.ref.taskId}`, '--stdin', '--no-notify', '--json'], text)
      const id = payload?.id ?? payload?.comment?.id
      if (!id) throw new Error('Todoist did not return a comment ID')
      return `comment:${id}`
    },
  }
}

function pageItems(payload) {
  const pages = Array.isArray(payload) ? payload : [payload]
  return pages.flatMap(page => page?.items ?? [])
}

function pageResults(payload) {
  const pages = Array.isArray(payload) ? payload : [payload]
  return pages.flatMap(page => Array.isArray(page) ? page : page ? [page] : [])
}

function ghCommentId(comment) { return comment.id }

export function createGitHubConnector(options, deps = {}) {
  const run = deps.runCommand ?? runCommand
  const owner = options.owner
  const label = options.label ?? 'dsh'
  async function gh(args, input) {
    const { stdout } = await run('gh', args, { input, timeoutMs: 60000 })
    if (!stdout.trim()) return null
    try { return JSON.parse(stdout) } catch { throw new Error('GitHub returned invalid JSON') }
  }
  async function verifyLogin() {
    const { stdout } = await run('gh', ['api', 'user', '--jq', '.login'], { timeoutMs: 30000 })
    if (stdout.trim() !== owner) throw new Error('GitHub account does not match the configured owner')
  }
  async function labelActor(repo, number) {
    const payload = await gh(['api', '-X', 'GET', `repos/${repo}/issues/${number}/events`, '-f', 'per_page=100', '--paginate', '--slurp'])
    const events = pageResults(payload)
      .filter(e => (e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name === label)
      .map((e, index) => ({ e, index }))
      .sort((a, b) => String(a.e.created_at ?? '').localeCompare(String(b.e.created_at ?? '')) || a.index - b.index)
    return events.at(-1)?.e ?? null
  }
  async function listComments(repo, number, pullRequest) {
    const conversation = pageResults(await gh(['api', '-X', 'GET', `repos/${repo}/issues/${number}/comments`, '-f', 'per_page=100', '--paginate', '--slurp']))
    const comments = conversation.map(c => ({
      id: `issue:${ghCommentId(c)}`,
      author: c.user?.login ?? '',
      body: cleanText(c.body),
      createdAt: c.created_at ?? '',
      url: c.html_url ?? '',
      kind: 'conversation',
      target: { kind: 'github-conversation' },
    }))
    if (pullRequest) {
      const review = pageResults(await gh(['api', '-X', 'GET', `repos/${repo}/pulls/${number}/comments`, '-f', 'per_page=100', '--paginate', '--slurp']))
      const parent = new Map(review.map(c => [c.id, c.in_reply_to_id]))
      const rootOf = c => {
        let root = c.id
        const seen = new Set()
        while (parent.get(root) != null && !seen.has(root)) {
          seen.add(root)
          root = parent.get(root)
        }
        return root
      }
      for (const c of review) {
        comments.push({
          id: `review:${ghCommentId(c)}`,
          author: c.user?.login ?? '',
          body: cleanText(c.body),
          createdAt: c.created_at ?? '',
          url: c.html_url ?? '',
          kind: 'review',
          path: c.path ?? '',
          line: c.line ?? c.original_line ?? null,
          target: { kind: 'github-review', rootId: String(rootOf(c)) },
        })
      }
    }
    return comments.filter(c => c.body.trim().length > 0).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  }
  function parseRepo(issue) {
    if (typeof issue.repository_url === 'string' && issue.repository_url.includes('/repos/')) return issue.repository_url.split('/repos/')[1]
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\//.exec(issue.html_url ?? '')
    return match?.[1] ?? ''
  }
  async function loadItem(ref, verify = true) {
    if (verify) await verifyLogin()
    const issue = await gh(['api', `repos/${ref.repo}/issues/${ref.number}`])
    if (!issue) return { active: false, item: null }
    const currentLabel = Array.isArray(issue.labels) && issue.labels.some(l => (typeof l === 'string' ? l : l.name) === label)
    if (!currentLabel || issue.state !== 'open' || issue.user?.login !== owner || !ref.repo.startsWith(owner + '/')) {
      return { active: false, item: null }
    }
    const last = await labelActor(ref.repo, ref.number)
    if (!last || last.event !== 'labeled' || last.actor?.login !== owner) return { active: false, item: null }
    const pullRequest = Boolean(issue.pull_request)
    const kind = pullRequest ? 'pr' : 'issue'
    const comments = await listComments(ref.repo, ref.number, pullRequest)
    return {
      active: true,
      item: {
        key: `github:${issue.node_id}`,
        source: 'github',
        ref: { repo: ref.repo, number: Number(ref.number), kind },
        title: cleanText(issue.title),
        description: cleanText(issue.body),
        url: cleanText(issue.html_url),
        comments,
      },
    }
  }
  return {
    source: 'github',
    owner,
    async listMarked() {
      await verifyLogin()
      const query = `user:${owner} author:${owner} label:${label} is:open`
      const payload = await gh(['api', '-X', 'GET', 'search/issues', '-f', `q=${query}`, '-f', 'per_page=100', '--paginate', '--slurp'])
      const pages = Array.isArray(payload) ? payload : [payload]
      if (pages.some(page => page?.incomplete_results === true)) throw new Error('GitHub search results are incomplete')
      const items = []
      const seen = new Set()
      for (const issue of pageItems(payload)) {
        if (seen.has(issue.node_id)) continue
        seen.add(issue.node_id)
        const repo = parseRepo(issue)
        if (!repo.startsWith(owner + '/')) continue
        const loaded = await loadItem({ repo, number: issue.number }, false)
        if (loaded.active) items.push(loaded.item)
      }
      return { items, activeKeys: items.map(item => item.key) }
    },
    async getItem(ref) { return loadItem(ref, true) },
    async deliver(item, target, text) {
      const body = JSON.stringify({ body: text })
      const review = target.kind === 'github-review'
      const path = review
        ? `repos/${item.ref.repo}/pulls/${item.ref.number}/comments/${target.rootId}/replies`
        : `repos/${item.ref.repo}/issues/${item.ref.number}/comments`
      const payload = await gh(['api', '-X', 'POST', path, '--input', '-'], body)
      if (!payload?.id) throw new Error('GitHub did not return a comment ID')
      return `${review ? 'review' : 'issue'}:${payload.id}`
    },
  }
}
