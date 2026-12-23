import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { createGitHubConnector, createTodoistConnector } from './src/connectors.js'
import { createSessionAdapter } from './src/sessions.js'
import { AsyncService } from './src/service.js'

export const name = 'dsh-async'
export const inject = ['agents', 'sessionController', 'sessionQuery', 'workspaceController', 'storageDomain']

function defaults(config = {}) {
  return {
    intervalMinutes: 15,
    todoistOwnerId: '54230062',
    githubOwner: 'scriptogre',
    label: 'dsh',
    workerPreset: 'async',
    workerProvider: 'deepseek-official',
    workerModel: 'deepseek-flash',
    workspaceTitle: 'Async',
    timeoutMinutes: 15,
    ...config,
  }
}

export async function ensureWorkspace(ctx, title, logger, path = join(homedir(), '.dsh', 'workspaces', 'async')) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const created = await ctx.workspaceController.create({ path })
  let workspace = created.workspace
  try {
    const renamed = await ctx.workspaceController.rename({ workspaceId: workspace.workspaceId, title })
    workspace = renamed.workspace ?? workspace
  } catch (error) {
    logger.warn(`dsh-async: could not rename the Async workspace: ${error instanceof Error ? error.message : String(error)}`)
  }
  return workspace.workspaceId
}

export async function apply(ctx, input = {}) {
  const config = defaults(input)
  const logger = ctx.logger ?? console
  const require = createRequire(process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : process.argv[1])
  const { z } = require('zod')
  const itemSchema = z.object({
    key: z.string(), source: z.enum(['todoist', 'github']),
    ref: z.record(z.string(), z.union([z.string(), z.number()])),
    title: z.string(), description: z.string(), url: z.string(),
    sessionId: z.string().nullable(), active: z.boolean(), settled: z.boolean(),
    knownIds: z.array(z.string()), pending: z.any().nullable(),
    createdAt: z.string(), updatedAt: z.string(), lastError: z.string().nullable().optional(),
  })
  const metaSchema = z.object({ done: z.boolean(), scannedAt: z.string() })
  const domain = await ctx.storageDomain.open({
    name: 'dsh_async', version: 1,
    tables: {
      items: { valueSchema: itemSchema },
      meta: { valueSchema: metaSchema },
    },
  })
  ctx.effect(() => () => domain.close())
  const items = domain.table('items')
  const meta = domain.table('meta')
  const workspaceId = await ensureWorkspace(ctx, config.workspaceTitle, logger)
  const sessions = createSessionAdapter(ctx, {
    workspaceId,
    preset: config.workerPreset,
    provider: config.workerProvider,
    model: config.workerModel,
    timeoutMs: Number(config.timeoutMinutes) * 60_000,
    logger,
  })
  const connectors = [
    createTodoistConnector({ ownerId: config.todoistOwnerId, label: config.label }),
    createGitHubConnector({ owner: config.githubOwner, label: config.label }),
  ]
  const service = new AsyncService({ connectors, items, meta, sessions, logger })
  const intervalMs = Math.max(1, Number(config.intervalMinutes) || 15) * 60_000
  const scan = () => { void service.scan().catch(error => logger.warn(`dsh-async: scan failed: ${error instanceof Error ? error.message : String(error)}`)) }
  ctx.effect(() => {
    const timer = setInterval(scan, intervalMs)
    const initial = setTimeout(scan, 2000)
    timer.unref?.()
    initial.unref?.()
    return () => {
      service.stop()
      clearInterval(timer)
      clearTimeout(initial)
    }
  })
}
