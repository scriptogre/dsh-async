import { homedir } from 'node:os'
import { join } from 'node:path'
import { run } from './run.js'

const helper = join(homedir(), '.agents', 'skills', 'managing-tasks', 'scripts', 'managing-tasks')
const list = value => Array.isArray(value) ? value : value?.results ?? []

export function formatTodoist(text) {
  // Skip code and existing Markdown links. Keep the original URL as the destination.
  const tokens = /```[\s\S]*?```|`[^`\n]*`|\]\(https?:\/\/[^\s]+|<?https?:\/\/[^\s<>`]+>?/gi
  return text.replace(tokens, token => {
    if (token.startsWith('`') || token.startsWith(']')) return token
    if (token.startsWith('<') && token.endsWith('>')) token = token.slice(1, -1)
    let url = token.replace(/[.,!?;:]+$/, '')
    if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1)
    const host = URL.parse(url)?.hostname.replace(/^www\./, '')
    return host ? `[${host}](${url})${token.slice(url.length)}` : token
  })
}

export function createTodoist(options) {
  const owner = String(options.ownerId)
  const label = options.label ?? 'dsh'
  const execute = options.run ?? run
  async function td(args, timeout) {
    return JSON.parse(await execute(helper, args, timeout))
  }
  async function projects() {
    return new Map(list(await td(['project', 'list', '--all', '--full', '--json'])).map(p => [String(p.id), p]))
  }
  function eligible(task, project) {
    return String(task?.addedByUid) === owner
      && !task.isDeleted && !task.checked && !task.completedAt
      && Array.isArray(task.labels) && task.labels.includes(label)
      && project && !project.isShared && !project.isDeleted && !project.isArchived
  }
  async function read(task) {
    const comments = list(await td(['comment', 'list', `id:${task.id}`, '--all', '--full', '--json']))
    return {
      key: `todoist:${task.id}`,
      ref: { taskId: String(task.id) },
      title: task.content ?? '',
      body: task.description ?? '',
      url: task.url ?? '',
      comments: comments
        .filter(c => !c.isDeleted && c.content)
        .map(c => ({ id: `comment:${c.id}`, author: String(c.postedUid ?? ''), body: c.content, at: c.postedAt ?? '' }))
        .sort((a, b) => a.at.localeCompare(b.at)),
    }
  }
  return {
    name: 'todoist',
    format: formatTodoist,
    owner,
    async scan() {
      const tasks = list(await td(['task', 'list', '--label', label, '--all', '--full', '--json']))
      const knownProjects = await projects()
      const found = []
      for (const task of tasks) {
        if (eligible(task, knownProjects.get(String(task.projectId)))) found.push(await read(task))
      }
      return found
    },
    async get(ref) {
      try {
        const view = await td(['task', 'view', `id:${ref.taskId}`, '--full', '--json'])
        const task = view.task ?? view
        if (!eligible(task, (await projects()).get(String(task.projectId)))) return null
        return read(task)
      } catch (error) {
        if (/(not found|404)/i.test(String(error.stderr ?? error.message))) return null
        throw error
      }
    },
    async post(item, text) {
      const result = await td(['comment', 'add', `id:${item.ref.taskId}`, '--content', text, '--no-notify', '--json'])
      if (!result?.id) throw new Error('Todoist did not return a comment ID')
      return `comment:${result.id}`
    },
  }
}
