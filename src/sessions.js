import { randomUUID } from 'node:crypto'

export function formatAnswer(value) {
  if (typeof value !== 'string') return null
  let text = value.trim()
  if (!text) return null
  if (/^dsh:/i.test(text)) text = text.slice(4).trim()
  if (!text) return null
  return `DSH: ${text}`
}

export const FAILURE_REPLY = "DSH: I couldn't finish this request. Reply here to try again."

/** Find the owner request and the final reply of its turn. */
export function extractTurnResult(events, requestId, fromSeq = 0) {
  const userIndex = events.findIndex(event =>
    event.seq >= fromSeq && event.type === 'user/message' && event.data?.source?.rpcId === requestId)
  if (userIndex < 0) return { kind: 'pending' }
  let turnStart = -1
  for (let index = userIndex - 1; index >= 0; index -= 1) {
    if (events[index].type === 'turn/start') { turnStart = index; break }
  }
  if (turnStart < 0) return { kind: 'pending' }
  const turn = events[turnStart].data?.turn
  let end = -1
  for (let index = userIndex + 1; index < events.length; index += 1) {
    if (events[index].type === 'turn/end' && events[index].data?.turn === turn) { end = index; break }
  }
  if (end < 0) return { kind: 'pending' }
  const reason = events[end].data?.reason?.kind
  if (reason !== 'completed') return { kind: 'error', reason: reason ?? 'failed' }
  let text = ''
  for (let index = userIndex + 1; index < end; index += 1) {
    const event = events[index]
    if (event.type !== 'assistant/message' || event.data?.turn !== turn) continue
    const blocks = event.data?.message?.content ?? []
    if (blocks.some(block => block.type === 'tool-call')) continue
    const value = blocks.filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()
    if (value) text = value
  }
  if (!text) return { kind: 'error', reason: 'empty' }
  return { kind: 'ok', text }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function createSessionAdapter(ctx, options) {
  const controller = ctx.sessionController
  const logger = options.logger ?? console
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000
  const workspaceId = options.workspaceId
  const preset = options.preset
  const provider = options.provider
  const model = options.model

  async function create(title) {
    const sessionId = `session-${randomUUID()}`
    const result = await controller.create({ sessionId, workspaceId, agentPreset: preset })
    const actual = result?.sessionId ?? sessionId
    try {
      await controller.rename({ sessionId: actual, title })
    } catch (error) {
      logger.warn(`dsh-async: session was created but not named: ${error instanceof Error ? error.message : String(error)}`)
    }
    return actual
  }

  async function currentSeq(sessionId) {
    const agent = ctx.agents.get(sessionId)
    if (agent) return agent.session.seq
    const observation = await ctx.sessionQuery.observeSession(sessionId)
    try {
      return observation.cursor + 1
    } finally {
      observation[Symbol.dispose]?.()
    }
  }

  async function submit(sessionId, requestId, text) {
    if (provider && model) await controller.selectModel({ sessionId, provider, model })
    await controller.prompt({
      sessionId,
      requestId,
      mode: 'queue',
      content: [{ type: 'text', text }],
    }, AbortSignal.timeout(60000))
  }

  async function readResult(sessionId, requestId, fromSeq) {
    const agent = ctx.agents.get(sessionId)
    if (agent) return extractTurnResult(agent.session.snapshotEvents(fromSeq), requestId, fromSeq)
    const observation = await ctx.sessionQuery.observeSession(sessionId)
    try {
      return extractTurnResult(observation.events.filter(event => event.seq >= fromSeq), requestId, fromSeq)
    } finally {
      observation[Symbol.dispose]?.()
    }
  }

  async function complete(sessionId, requestId, fromSeq, text) {
    // The same request ID resumes the same queued input or recognizes the completed turn.
    await submit(sessionId, requestId, text)
    const agent = ctx.agents.get(sessionId)
    if (!agent) return { kind: 'error', reason: 'no-agent' }
    let timedOut = false
    let timer
    await Promise.race([
      agent.whenIdle(),
      new Promise(resolve => { timer = setTimeout(() => { timedOut = true; resolve() }, timeoutMs) }),
    ])
    clearTimeout(timer)
    if (timedOut) {
      agent.cancel({ kind: 'user' })
      await Promise.race([agent.whenIdle(), wait(1000)])
    }
    const result = await readResult(sessionId, requestId, fromSeq)
    if (result.kind === 'pending') return { kind: 'error', reason: timedOut ? 'timeout' : 'no-result' }
    return result
  }

  return { create, currentSeq, submit, complete }
}
