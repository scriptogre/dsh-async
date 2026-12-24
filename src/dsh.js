import { randomUUID } from 'node:crypto'

export const FAILURE_REPLY = "I couldn't finish this request. Reply here to try again."

export function formatAnswer(value) {
  const text = String(value ?? '').trim().replace(/^dsh:\s*/i, '').trim()
  return text || FAILURE_REPLY
}

export function extractResult(events, fromSeq = 0) {
  const slice = events.filter(event => event.seq >= fromSeq)
  const end = slice.findLast(event => event.type === 'turn/end')
  if (!end) return null
  if (end.data?.reason?.kind !== 'completed') return FAILURE_REPLY
  const turn = end.data.turn
  const start = slice.findLast(event => event.type === 'turn/start' && event.data?.turn === turn)
  if (!start) return FAILURE_REPLY
  const message = slice.findLast(event => event.type === 'assistant/message'
    && event.data?.turn === turn && event.seq > start.seq
    && !event.data.message.content.some(block => block.type === 'tool-call'))
  if (!message) return FAILURE_REPLY
  const text = message.data.message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  return formatAnswer(text)
}

export function createDsh(ctx, options) {
  const controller = ctx.sessionController
  const logger = options.logger ?? console
  const provider = options.provider
  const model = options.model
  const reasoningEffort = options.reasoningEffort || (provider === 'openai-codex' && model === 'gpt-6.3-astra' ? 'xhigh' : undefined)
  const workspaceId = options.workspaceId
  const preset = options.preset
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000

  async function create(title) {
    const sessionId = `session-${randomUUID()}`
    const result = await controller.create({ sessionId, workspaceId, agentPreset: preset })
    const actual = result?.sessionId ?? sessionId
    try { await controller.rename({ sessionId: actual, title }) }
    catch (error) { logger.warn(`dsh-async: session was not named: ${error?.message ?? error}`) }
    return actual
  }

  async function currentSeq(sessionId) {
    const agent = ctx.agents.get(sessionId)
    if (agent) return agent.session.seq
    const observation = await ctx.sessionQuery.observeSession(sessionId)
    try { return observation.cursor + 1 } finally { observation[Symbol.dispose]?.() }
  }

  async function prompt(sessionId, requestId, text, attachments = []) {
    if (provider && model) await controller.selectModel({ sessionId, provider, model, reasoningEffort })
    await controller.prompt({
      sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }, ...attachments],
    }, AbortSignal.timeout(60000))
  }

  async function run(sessionId, requestId, fromSeq, text, onAccepted, attachments = []) {
    await prompt(sessionId, requestId, text, attachments)
    onAccepted?.()
    const agent = ctx.agents.get(sessionId)
    if (!agent) return FAILURE_REPLY
    let timer
    const timedOut = await Promise.race([
      agent.whenIdle().then(() => false),
      new Promise(resolve => { timer = setTimeout(() => { agent.cancel({ kind: 'user' }); resolve(true) }, timeoutMs) }),
    ])
    clearTimeout(timer)
    if (timedOut) await Promise.race([agent.whenIdle(), new Promise(resolve => setTimeout(resolve, 500))])
    return extractResult(agent.session.snapshotEvents(fromSeq), fromSeq) ?? FAILURE_REPLY
  }

  return { create, currentSeq, run }
}
