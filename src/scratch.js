import { mkdir, mkdtempDisposable } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function installScratch(ctx) {
  const runs = new Map()
  // Landlock permits all commands to write under /tmp. Give each session a narrower grant elsewhere.
  const cache = join(homedir(), '.cache')

  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const { session } = agent
    if (!runs.has(session)) {
      await mkdir(cache, { recursive: true })
      const dir = await mkdtempDisposable(join(cache, 'dsh-scratch-'))
      try {
        const revoke = ctx.sandboxPolicy.registerWritableRoot(session, dir.path)
        runs.set(session, { dir, revoke })
      } catch (error) {
        await dir.remove()
        throw error
      }
    }
    return next()
  })

  ctx.systemPrompt.context({
    name: 'dsh-async:scratch',
    order: ctx.systemPrompt.getContextOrder('SANDBOX_POLICY') + 1,
    interpolate: false,
    text: ({ agent }) => {
      const path = runs.get(agent?.session)?.dir.path
      return path ? `Use ${JSON.stringify(path)} for all experiments, intermediate files and downloads instead of /tmp or the workspace. It is deleted when this run ends. Keep requested deliverables and project edits outside it.` : ''
    },
  })

  async function release(session) {
    const run = runs.get(session)
    if (!run) return
    runs.delete(session)
    run.revoke()
    await run.dir.remove()
  }
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') return release(agent.session)
  })
  ctx.on('agent/disposed', ({ agent }) => release(agent.session))
  ctx.effect(() => async () => { await Promise.all([...runs.keys()].map(release)) })
}
