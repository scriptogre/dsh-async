import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createDsh } from './src/dsh.js'
import { createGitHub } from './src/github.js'
import { createTodoist } from './src/todoist.js'
import { AsyncService } from './src/service.js'
import { ensureWorkspace } from './src/workspace.js'

const require = createRequire(process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : process.argv[1])
const z = require('@deepseek-ai/schemastery')

export const name = 'dsh-async'
export const inject = ['agents', 'sessionController', 'sessionQuery', 'workspaceController', 'storageDomain']

export const DEFAULT_WORKER_PROMPT = 'Return only the deliverable. Use at most two short sentences or three links. For a plan, list only the first three steps. If blocked, ask one specific question.'

export const Config = z.object({
  intervalMinutes: z.number().step(1).min(1).default(15).description('Minutes between scans.').volatile(),
  timeoutMinutes: z.number().step(1).min(1).default(15).description('Minutes allowed for one worker reply.').volatile(),
  workspaceTitle: z.string().default('Async').description('Workspace that holds the private sessions.').volatile(),
  todoistOwnerId: z.string().default('54230062').description('Todoist user ID that owns accepted tasks.').volatile(),
  githubOwner: z.string().default('scriptogre').description('GitHub login that owns accepted issues and PRs.').volatile(),
  label: z.string().default('dsh').description('Label name for both sources.').volatile(),
  workerPreset: z.string().default('async').description('Agent preset for new worker sessions.').volatile(),
  workerProvider: z.string().default('deepseek-official').description('Model provider for worker sessions.').volatile(),
  workerModel: z.string().default('deepseek-flash').description('Model ID for worker sessions.').volatile(),
  workerInstructions: z.string().default(DEFAULT_WORKER_PROMPT).description('Instructions prepended to every worker request.').volatile(),
})

const arg = (config, name, fallback) => {
  const field = config[name]
  const value = typeof field?.get === 'function' ? field.get() : field
  return value === undefined ? fallback : value
}

export async function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console
  const zod = require('zod')
  const domain = await ctx.storageDomain.open({
    name: 'dsh_async', version: 1,
    tables: { items: { valueSchema: zod.any() }, meta: { valueSchema: zod.any() } },
  })
  ctx.effect(() => () => domain.close())
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  let workspaceTitle = String(arg(config, 'workspaceTitle', 'Async'))
  let workspaceId = await ensureWorkspace(ctx, workspaceTitle, logger)
  const service = new AsyncService({
    components: [], items: domain.table('items'), meta: domain.table('meta'), dsh: null, logger,
  })
  service.prepare = async () => {
    const title = String(arg(config, 'workspaceTitle', 'Async'))
    if (title !== workspaceTitle) {
      workspaceId = await ensureWorkspace(ctx, title, logger)
      workspaceTitle = title
    }
    service.components = [
      createTodoist({ ownerId: String(arg(config, 'todoistOwnerId', '54230062')), label: String(arg(config, 'label', 'dsh')) }),
      createGitHub({ owner: String(arg(config, 'githubOwner', 'scriptogre')), label: String(arg(config, 'label', 'dsh')) }),
    ]
    service.dsh = createDsh(ctx, {
      workspaceId, preset: String(arg(config, 'workerPreset', 'async')),
      provider: String(arg(config, 'workerProvider', 'deepseek-official')),
      model: String(arg(config, 'workerModel', 'deepseek-flash')),
      timeoutMs: Number(arg(config, 'timeoutMinutes', 15)) * 60_000, logger,
    })
    service.instructions = String(arg(config, 'workerInstructions', DEFAULT_WORKER_PROMPT) ?? '')
  }
  let lastScan = 0
  const scan = (source) => {
    if (!source) lastScan = Date.now()
    return service.scan(source).catch(error => {
      logger.warn(`dsh-async: scan failed: ${error?.message ?? error}`)
    })
  }
  ctx.inject(['webhookRuntime'], child => {
    function listen(kind, accepts) {
      child.effect(() => child.webhookRuntime.register({
        id: `async-${kind}`, kind,
        run({ source, event }) {
          if (source === 'dsh-async' && accepts(event)) void scan(kind)
          return null
        },
      }))
    }
    listen('github', ({ name, payload }) => {
      const owner = arg(config, 'githubOwner', 'scriptogre')
      return ['issues', 'pull_request', 'issue_comment', 'pull_request_review_comment'].includes(name)
        && payload.repository?.owner?.login === owner && payload.sender?.login === owner
        && !/^DSH:/i.test(payload.comment?.body ?? '')
    })
    listen('todoist', ({ name, userId }) =>
      ['item:added', 'item:updated', 'note:added'].includes(name)
      && userId === arg(config, 'todoistOwnerId', '54230062'))
  })
  const interval = () => Math.max(60_000, (Number(arg(config, 'intervalMinutes', 15)) || 15) * 60_000)
  ctx.effect(() => {
    const initial = setTimeout(() => { void scan() }, 2000)
    const timer = setInterval(() => { if (Date.now() - lastScan >= interval()) void scan() }, 30_000)
    initial.unref?.()
    timer.unref?.()
    return () => { service.stop(); clearTimeout(initial); clearInterval(timer) }
  })
}
