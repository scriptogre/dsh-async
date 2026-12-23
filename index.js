import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { createDsh } from './src/dsh.js'
import { createGitHub } from './src/github.js'
import { createTodoist } from './src/todoist.js'
import { AsyncService } from './src/service.js'

export const name = 'dsh-async'
export const inject = ['agents', 'sessionController', 'sessionQuery', 'workspaceController', 'storageDomain']

const defaults = config => ({
  intervalMinutes: 15, todoistOwnerId: '54230062', githubOwner: 'scriptogre', label: 'dsh',
  workerPreset: 'async', workerProvider: 'deepseek-official', workerModel: 'deepseek-flash',
  workspaceTitle: 'Async', timeoutMinutes: 15, ...config,
})

export async function ensureWorkspace(ctx, title, logger, path = join(homedir(), '.dsh', 'workspaces', 'async')) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const created = await ctx.workspaceController.create({ path })
  let workspace = created.workspace
  try {
    const renamed = await ctx.workspaceController.rename({ workspaceId: workspace.workspaceId, title })
    workspace = renamed.workspace ?? workspace
  } catch (error) {
    logger.warn(`dsh-async: could not rename the workspace: ${error?.message ?? error}`)
  }
  return workspace.workspaceId
}

export async function apply(ctx, config = {}) {
  const options = defaults(config)
  const logger = ctx.logger ?? console
  const require = createRequire(process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : process.argv[1])
  const { z } = require('zod')
  const domain = await ctx.storageDomain.open({
    name: 'dsh_async', version: 1,
    tables: { items: { valueSchema: z.any() }, meta: { valueSchema: z.any() } },
  })
  ctx.effect(() => () => domain.close())
  const workspaceId = await ensureWorkspace(ctx, options.workspaceTitle, logger)
  const dsh = createDsh(ctx, {
    workspaceId, preset: options.workerPreset, provider: options.workerProvider,
    model: options.workerModel, timeoutMs: Number(options.timeoutMinutes) * 60_000, logger,
  })
  const service = new AsyncService({
    components: [
      createTodoist({ ownerId: options.todoistOwnerId, label: options.label }),
      createGitHub({ owner: options.githubOwner, label: options.label }),
    ],
    items: domain.table('items'), meta: domain.table('meta'), dsh, logger,
  })
  const intervalMs = Math.max(1, Number(options.intervalMinutes) || 15) * 60_000
  const scan = () => { void service.scan().catch(error => logger.warn(`dsh-async: scan failed: ${error?.message ?? error}`)) }
  ctx.effect(() => {
    const timer = setInterval(scan, intervalMs)
    const initial = setTimeout(scan, 2000)
    timer.unref?.()
    initial.unref?.()
    return () => { service.stop(); clearInterval(timer); clearTimeout(initial) }
  })
}
