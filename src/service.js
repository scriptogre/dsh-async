import { randomUUID } from 'node:crypto'
import { FAILURE_REPLY } from './dsh.js'

const errorText = error => String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 300)
const clean = value => String(value ?? 'Untitled').replace(/\s+/g, ' ').replace(/'/g, '’').trim() || 'Untitled'

export class AsyncService {
  constructor({ components, items, meta, dsh, logger = console, createId = () => randomUUID(), instructions = '' }) {
    this.components = components
    this.items = items
    this.meta = meta
    this.dsh = dsh
    this.logger = logger
    this.createId = createId
    this.instructions = instructions
    this.running = false
    this.stopped = false
  }

  start(intervalMinutes = () => 1) {
    const poll = () => {
      this.timer = setTimeout(poll, Math.max(1, intervalMinutes()) * 60_000).unref()
      this.scan().catch(error => this.logger.warn(`dsh-async: scan failed: ${errorText(error)}`))
    }
    this.timer = setTimeout(poll, 2000).unref()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }

  save(record) { return this.items.put(record.key, record).then(() => record) }

  ownerComments(component, item) {
    return item.comments
      .filter(comment => comment.author === component.owner && comment.body.trim() && !/^dsh:/i.test(comment.body.trim()))
      .slice()
      .sort((a, b) => a.at.localeCompare(b.at))
  }

  freshComments(component, item, record) {
    const known = new Set(record.knownIds)
    return this.ownerComments(component, item).filter(comment => !known.has(comment.id))
  }

  newRecord(item, settled) {
    return {
      key: item.key, ref: item.ref, title: item.title, description: item.body, url: item.url,
      sessionId: null, active: true, settled, knownIds: item.comments.map(comment => comment.id), pending: null,
    }
  }

  sessionTitle(record) {
    if (record.key.startsWith('todoist:')) return `Todoist: '${clean(record.title).slice(0, 100)}'`
    const repo = String(record.ref.repo).split('/').pop()
    return `GitHub: ${repo} ${record.ref.kind === 'pr' ? 'PR' : 'issue'} #${record.ref.number}`
  }

  pending(prompt, target = 'conversation', comments = []) {
    const commentIds = comments.map(comment => comment.id)
    return { requestId: `async-${this.createId()}`, prompt, target, commentIds, baselineSeq: null, delivery: null }
  }

  initialPrompt(component, item, reactivated) {
    const comments = this.ownerComments(component, item).slice(-10)
    const lines = [
      this.instructions,
      reactivated ? 'The owner marked this item again.' : 'The owner marked this item for asynchronous work.',
      `Source: ${component.name}`, `Title: ${item.title}`, `URL: ${item.url}`,
      `Task description:\n${item.body || '(empty)'}`,
    ]
    if (comments.length) lines.push('Owner comments:\n' + comments.map(comment => `- ${comment.body}`).join('\n'))
    lines.push('Do the requested work now.')
    return lines.filter(Boolean).join('\n')
  }

  followupPrompt(comments) {
    const lines = [this.instructions, 'New owner comments on this thread. Continue the same session.']
    for (const comment of comments) {
      const where = comment.target?.startsWith('review:') ? ` (inline at ${comment.path ?? 'code'}${comment.line ? `:${comment.line}` : ''})` : ''
      lines.push(`New owner comment${where}:`, comment.body)
    }
    return lines.filter(Boolean).join('\n')
  }

  async queueInitial(component, item, record, reactivated, fresh) {
    return this.save({
      ...record, active: true, settled: true,
      knownIds: item.comments.map(comment => comment.id),
      pending: this.pending(this.initialPrompt(component, item, reactivated), fresh[0]?.target, fresh.slice(-10)),
    })
  }

  async queueFollowup(component, item, record, comments) {
    const target = comments[0].target ?? 'conversation'
    const selected = comments.filter(comment => (comment.target ?? 'conversation') === target)
    return this.save({
      ...record, active: true,
      knownIds: [...new Set([...record.knownIds, ...selected.map(comment => comment.id)])],
      pending: this.pending(this.followupPrompt(selected), target, selected),
    })
  }

  async markMissing(component, activeKeys) {
    for (const [key, record] of [...this.items.entries()]) {
      if (record?.ref && record.key.startsWith(component.name + ':') && record.active && !activeKeys.has(key)) {
        await this.save({ ...record, active: false, pending: null })
      }
    }
  }

  async baseline(component) {
    const found = await component.scan()
    await this.markMissing(component, new Set(found.map(item => item.key)))
    for (const item of found) {
      if (!this.items.get(item.key)) await this.save(this.newRecord(item, true))
    }
    await this.meta.put(`baseline:${component.name}`, { done: true })
  }

  async reconcile(component) {
    const found = await component.scan()
    await this.markMissing(component, new Set(found.map(item => item.key)))
    for (const item of found) {
      if (this.stopped) return
      let record = this.items.get(item.key)
      let reactivated = false
      if (!record) record = await this.save(this.newRecord(item, false))
      else {
        reactivated = !record.active
        record = await this.save({
          ...record, ref: item.ref, title: item.title, description: item.body, url: item.url,
          active: true, pending: reactivated ? null : record.pending,
        })
      }
      const fresh = this.freshComments(component, item, record)
      if (!record.pending) {
        if (reactivated || !record.settled || (!record.sessionId && fresh.length)) {
          record = await this.queueInitial(component, item, record, reactivated, fresh)
        } else if (fresh.length) {
          record = await this.queueFollowup(component, item, record, fresh)
        }
      }
      if (record.pending) {
        try { await this.work(component, record) }
        catch (error) { this.logger.warn(`dsh-async: ${component.name} work failed: ${errorText(error)}`) }
      }
    }
  }

  async acknowledge(component, { ref, pending }) {
    if (!component.acknowledge) return
    for (const id of pending.commentIds?.length ? pending.commentIds : [undefined]) {
      try { await component.acknowledge(ref, id) }
      catch (error) { this.logger.warn(`dsh-async: reaction failed: ${errorText(error)}`) }
    }
  }

  async work(component, input) {
    let record = input
    let pending = record.pending
    let delivery = typeof pending.delivery === 'string' ? pending.delivery : pending.delivery?.text
    if (!delivery) {
      try {
        if (!record.sessionId) record = await this.save({ ...record, sessionId: await this.dsh.create(this.sessionTitle(record)) })
        if (pending.baselineSeq == null) {
          pending = { ...pending, baselineSeq: await this.dsh.currentSeq(record.sessionId) }
          record = await this.save({ ...record, pending })
        }
        delivery = await this.dsh.run(record.sessionId, pending.requestId, pending.baselineSeq, pending.prompt,
          () => this.acknowledge(component, record))
      } catch (error) {
        this.logger.warn(`dsh-async: ${component.name} work failed: ${errorText(error)}`)
        delivery = FAILURE_REPLY
      }
      pending = { ...pending, delivery }
      record = await this.save({ ...record, pending })
    }
    const item = await component.get(record.ref)
    if (!item) { await this.save({ ...record, active: false, pending: null }); return }
    const existing = item.comments.find(comment => comment.author === component.owner
      && comment.body.trim() === delivery.trim() && !record.knownIds.includes(comment.id))
    const id = existing?.id ?? await component.post(item, delivery, pending.target ?? 'conversation')
    await this.save({ ...record, knownIds: [...new Set([...record.knownIds, id])], pending: null })
  }

  async scan() {
    if (this.running || this.stopped) return
    this.running = true
    try {
      await this.prepare?.()
      for (const component of this.components) {
        if (this.stopped) break
        try {
          if (!this.meta.get(`baseline:${component.name}`)?.done) await this.baseline(component)
          else await this.reconcile(component)
        } catch (error) { this.logger.warn(`dsh-async: ${component.name} scan failed: ${errorText(error)}`) }
      }
    } finally { this.running = false }
  }
}
