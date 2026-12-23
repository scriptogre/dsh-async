import { randomUUID } from 'node:crypto'
import { FAILURE_REPLY, formatAnswer } from './sessions.js'

function unique(values) { return [...new Set(values)] }
function commentKey(comment) {
  return comment.kind === 'review' ? `review:${comment.target.rootId}` : 'conversation'
}

function safeError(error) {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/\s+/g, ' ').slice(0, 300)
}

function cleanTitle(value) {
  return String(value || 'Untitled').replace(/\s+/g, ' ').replace(/'/g, '’').trim() || 'Untitled'
}

export class AsyncService {
  constructor({ connectors, items, meta, sessions, logger = console, now = () => new Date(), createId = () => randomUUID(), maxRoundsPerScan = 6 }) {
    this.connectors = connectors
    this.items = items
    this.meta = meta
    this.sessions = sessions
    this.logger = logger
    this.now = now
    this.createId = createId
    this.maxRoundsPerScan = maxRoundsPerScan
    this.running = false
    this.stopped = false
  }

  timestamp() { return new Date(this.now()).toISOString() }
  stop() { this.stopped = true }

  newRecord(found, { knownIds, settled }) {
    const stamp = this.timestamp()
    return {
      key: found.key, source: found.source, ref: found.ref,
      title: found.title, description: found.description, url: found.url,
      sessionId: null, active: true, settled, knownIds: unique(knownIds),
      pending: null, createdAt: stamp, updatedAt: stamp,
    }
  }

  save(record) {
    const next = { ...record, updatedAt: this.timestamp() }
    return this.items.put(next.key, next).then(() => next)
  }

  sessionTitle(record) {
    if (record.source === 'todoist') return `Todoist: '${cleanTitle(record.title)}'`.slice(0, 120)
    const repo = String(record.ref?.repo ?? '').split('/').pop() || 'repository'
    const kind = record.ref?.kind === 'pr' ? 'PR' : 'issue'
    return `GitHub: ${repo} ${kind} #${record.ref?.number}`
  }

  initialPrompt(found, comments, reactivated) {
    const lines = [
      reactivated ? 'The owner marked this item again.' : 'The owner marked this item for asynchronous work.',
      `Source: ${found.source}`,
      `Title: ${found.title}`,
      `URL: ${found.url}`,
      'Request:', found.description || '(empty description)',
    ]
    if (comments.length) {
      lines.push('Existing owner comments for context:')
      for (const comment of comments) lines.push(`- ${comment.body}`)
    }
    lines.push('Do the requested work now. Return only the deliverable. The host will post it to the original thread.')
    return lines.join('\n')
  }

  followupPrompt(comments) {
    const lines = ['The owner added follow-up comments to this same thread. Continue this session and do not repeat finished work.']
    for (const comment of comments) {
      if (comment.kind === 'review') {
        const at = comment.line == null ? comment.path : `${comment.path}:${comment.line}`
        lines.push(`Inline PR comment${at ? ` at ${at}` : ''}:`, comment.body)
      } else lines.push('Comment:', comment.body)
    }
    lines.push('Return only the deliverable. The host will reply in the same thread.')
    return lines.join('\n')
  }

  makePending(prompt, target, inputIds) {
    return {
      requestId: `async-${this.createId()}`, prompt, inputIds: unique(inputIds), target,
      accepted: false, baselineSeq: null, delivery: null, attempts: 0, createdAt: this.timestamp(),
    }
  }

  ownerComments(connector, comments) {
    return comments
      .filter(comment => comment.author === connector.owner && comment.body.trim())
      .filter(comment => !/^dsh:/i.test(comment.body.trim()))
      .slice()
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  }

  async enqueueInitial(connector, found, record, reactivated) {
    const knownIds = unique([...record.knownIds, ...found.comments.map(comment => comment.id)])
    const context = this.ownerComments(connector, found.comments).slice(-10)
    const target = found.source === 'todoist' ? { kind: 'todoist' } : { kind: 'github-conversation' }
    const pending = this.makePending(this.initialPrompt(found, context, reactivated), target, [])
    return this.save({ ...record, active: true, settled: true, knownIds, pending })
  }

  async enqueueFollowup(connector, found, record) {
    const known = new Set(record.knownIds)
    const fresh = this.ownerComments(connector, found.comments).filter(comment => !known.has(comment.id))
    if (!fresh.length) return record
    const first = fresh[0]
    const key = commentKey(first)
    const selected = fresh.filter(comment => commentKey(comment) === key)
    const selectedIds = new Set(selected.map(comment => comment.id))
    let prompt = this.followupPrompt(selected)
    if (!record.sessionId) {
      const context = this.ownerComments(connector, found.comments).filter(comment => !selectedIds.has(comment.id)).slice(-10)
      prompt = this.initialPrompt(found, context, false) + '\n\n' + prompt
    }
    const pending = this.makePending(prompt, first.target, selected.map(comment => comment.id))
    return this.save({ ...record, active: true, knownIds: unique([...record.knownIds, ...selected.map(comment => comment.id)]), pending })
  }

  async markMissing(connector, activeKeys) {
    const active = new Set(activeKeys)
    for (const [key, record] of [...this.items.entries()]) {
      if (record.source !== connector.source || !record.active || active.has(key)) continue
      await this.save({ ...record, active: false, pending: null })
    }
  }

  async baseline(connector) {
    const snapshot = await connector.listMarked()
    await this.markMissing(connector, snapshot.activeKeys)
    for (const found of snapshot.items) {
      if (this.items.get(found.key)) continue
      await this.items.put(found.key, this.newRecord(found, { knownIds: found.comments.map(c => c.id), settled: true }))
    }
    await this.meta.put(`baseline:${connector.source}`, { done: true, scannedAt: this.timestamp() })
  }

  async scan() {
    if (this.running || this.stopped) return
    this.running = true
    try {
      for (const connector of this.connectors) {
        if (this.stopped) break
        try { await this.scanConnector(connector) }
        catch (error) { this.logger.warn(`dsh-async: ${connector.source} scan failed: ${safeError(error)}`) }
      }
    } finally { this.running = false }
  }

  async scanConnector(connector) {
    const marker = this.meta.get(`baseline:${connector.source}`)
    if (!marker?.done) return this.baseline(connector)
    const snapshot = await connector.listMarked()
    await this.markMissing(connector, snapshot.activeKeys)
    for (const found of snapshot.items) {
      if (this.stopped) return
      let record = this.items.get(found.key)
      if (!record) {
        record = this.newRecord(found, { knownIds: found.comments.map(c => c.id), settled: false })
        record = await this.save(record)
        record = await this.enqueueInitial(connector, found, record, false)
        await this.drain(connector, record.key)
        continue
      }
      const reactivated = !record.active
      record = await this.save({
        ...record, active: true, ref: found.ref, title: found.title,
        description: found.description, url: found.url, pending: reactivated ? null : record.pending,
      })
      if (reactivated) {
        record = await this.enqueueInitial(connector, found, record, true)
      } else if (!record.pending) {
        record = record.settled
          ? await this.enqueueFollowup(connector, found, record)
          : await this.enqueueInitial(connector, found, record, false)
      }
      if (record.pending) await this.drain(connector, record.key)
    }
  }

  async drain(connector, key) {
    for (let round = 0; round < this.maxRoundsPerScan; round += 1) {
      let record = this.items.get(key)
      if (!record?.active || !record.pending) return
      try { await this.processPending(connector, record) }
      catch (error) {
        this.logger.warn(`dsh-async: ${connector.source} work failed: ${safeError(error)}`)
        return
      }
      record = this.items.get(key)
      if (record?.pending) return
      let fresh
      try { fresh = await connector.getItem(record.ref) }
      catch (error) { this.logger.warn(`dsh-async: ${connector.source} check failed: ${safeError(error)}`); return }
      if (!fresh.active) { await this.save({ ...record, active: false, pending: null }); return }
      record = await this.save({
        ...record, ref: fresh.item.ref, title: fresh.item.title, description: fresh.item.description, url: fresh.item.url,
      })
      record = record.settled
        ? await this.enqueueFollowup(connector, fresh.item, record)
        : await this.enqueueInitial(connector, fresh.item, record, false)
      if (!record.pending) return
    }
  }

  async processPending(connector, record) {
    let current = record.pending
    if (current.delivery) return this.deliverPending(connector, record)
    const live = await connector.getItem(record.ref)
    if (!live.active) { await this.save({ ...record, active: false, pending: null }); return }
    record = await this.save({ ...record, title: live.item.title, description: live.item.description, url: live.item.url })
    let outcome
    try {
      if (!record.sessionId) {
        const sessionId = await this.sessions.create(this.sessionTitle(record))
        record = await this.save({ ...record, sessionId })
      }
      if (record.pending.baselineSeq == null) {
        const fromSeq = record.pending.accepted ? 0 : await this.sessions.currentSeq(record.sessionId)
        record = await this.save({ ...record, pending: { ...record.pending, baselineSeq: fromSeq } })
      }
      if (!record.pending.accepted) {
        await this.sessions.submit(record.sessionId, record.pending.requestId, record.pending.prompt)
        record = await this.save({ ...record, pending: { ...record.pending, accepted: true } })
      }
      outcome = await this.sessions.complete(record.sessionId, record.pending.requestId, record.pending.baselineSeq, record.pending.prompt)
    } catch (error) {
      record = this.items.get(record.key)
      if (!record?.pending) throw error
      const attempts = (record.pending.attempts ?? 0) + 1
      record = await this.save({ ...record, pending: { ...record.pending, attempts }, lastError: safeError(error) })
      if (attempts < 3) throw error
      record = await this.save({ ...record, pending: { ...record.pending, delivery: { text: FAILURE_REPLY, createdAt: this.timestamp(), target: record.pending.target } } })
      await this.deliverPending(connector, record)
      return
    }
    const text = outcome.kind === 'ok' ? (formatAnswer(outcome.text) ?? FAILURE_REPLY) : FAILURE_REPLY
    record = await this.save({ ...record, pending: { ...record.pending, delivery: { text, createdAt: this.timestamp(), target: record.pending.target } } })
    await this.deliverPending(connector, record)
  }

  async deliverPending(connector, record) {
    const delivery = record.pending.delivery
    const live = await connector.getItem(record.ref)
    if (!live.active) { await this.save({ ...record, active: false, pending: null }); return }
    const existing = live.item.comments.find(comment =>
      comment.author === connector.owner && comment.body.trim() === delivery.text.trim() && !record.knownIds.includes(comment.id))
    const outputId = existing?.id ?? await connector.deliver(live.item, delivery.target, delivery.text)
    await this.save({ ...record, active: true, knownIds: unique([...record.knownIds, outputId]), pending: null, lastError: null })
  }
}
