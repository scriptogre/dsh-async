import { homedir } from 'node:os'
import { join } from 'node:path'
import { run } from './run.js'

const helper = join(homedir(), '.agents', 'skills', 'managing-tasks', 'scripts', 'managing-tasks')
const list = value => Array.isArray(value) ? value : value?.results ?? []
const IMAGE_TYPES = new Map([
  ['image/png', 'image/png'], ['image/jpeg', 'image/jpeg'], ['image/jpg', 'image/jpeg'],
  ['image/webp', 'image/webp'], ['image/gif', 'image/gif'],
])
const imageType = value => IMAGE_TYPES.get(String(value ?? '').split(';')[0].trim().toLowerCase())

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
  async function loadAttachments(attachments) {
    const parts = []
    for (const attachment of attachments) {
      try {
        const file = await td(['attachment', 'view', attachment.url, '--json'])
        const mediaType = imageType(file.contentType) ?? imageType(attachment.type)
        if (mediaType) {
          parts.push({ type: 'image', mediaType, data: file.content, name: file.fileName ?? attachment.name })
        } else if (file.encoding !== 'base64') {
          parts.push({ type: 'text', text: `Attachment ${file.fileName ?? attachment.name}:\n${file.content}` })
        } else {
          parts.push({ type: 'text', text: `Attachment ${file.fileName ?? attachment.name} (${file.contentType ?? attachment.type}) is not a readable image or text file.` })
        }
      } catch (error) {
        parts.push({ type: 'text', text: `Attachment ${attachment.name} could not be loaded: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 200)}` })
      }
    }
    return parts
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
        .filter(c => !c.isDeleted && (c.content?.trim() || c.fileAttachment?.fileUrl))
        .map(c => ({
          id: `comment:${c.id}`, author: String(c.postedUid ?? ''), body: c.content ?? '', at: c.postedAt ?? '',
          ...(c.fileAttachment?.fileUrl ? { attachments: [{
            id: `attachment:${c.id}`, name: c.fileAttachment.fileName ?? 'attachment',
            type: c.fileAttachment.fileType ?? '', bytes: c.fileAttachment.fileSize ?? 0,
            url: c.fileAttachment.fileUrl,
          }] } : {}),
        }))
        .sort((a, b) => a.at.localeCompare(b.at)),
    }
  }
  return {
    name: 'todoist',
    format: formatTodoist,
    owner,
    readAttachments: loadAttachments,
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
      const result = await td(['comment', 'add', `id:${item.ref.taskId}`, '--content', text, '--notify', 'me', '--json'])
      if (!result?.id) throw new Error('Todoist did not return a comment ID')
      return `comment:${result.id}`
    },
  }
}
