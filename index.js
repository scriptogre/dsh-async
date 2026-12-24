import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createDsh } from './src/dsh.js'
import { createGitHub } from './src/github.js'
import { createTodoist } from './src/todoist.js'
import { AsyncService } from './src/service.js'
import { installScratch } from './src/scratch.js'
import { ensureWorkspace } from './src/workspace.js'

const require = createRequire(process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : process.argv[1])
const z = require('@deepseek-ai/schemastery')

export const name = 'dsh-async'
export const inject = ['agents', 'agentPresets', 'sessionController', 'sessionQuery', 'workspaceController', 'storageDomain', 'sandboxPolicy', 'systemPrompt']

export const DEFAULT_WORKER_PROMPT = [
  'Answer in the language of the latest request. Lead with the result or recommendation and the reason.',
  'Give enough detail to act. Use short paragraphs and one bullet per option or step.',
  'Use short, descriptive Markdown links, like [View listing](https://example.com/item). Never paste bare URLs.',
  'Skip progress reports and local file paths. If blocked, ask one specific question.',
].join('\n')

export const Config = z.object({
  intervalMinutes: z.number().step(1).min(1).default(1).description('Minutes between scans.').volatile(),
  timeoutMinutes: z.number().step(1).min(1).default(15).description('Minutes allowed for one worker reply.').volatile(),
  workspaceTitle: z.string().default('Async').description('Workspace that holds the private sessions.').volatile(),
  todoistOwnerId: z.string().default('54230062').description('Todoist user ID that owns accepted tasks.').volatile(),
  githubOwner: z.string().default('scriptogre').description('GitHub login that owns accepted issues and PRs.').volatile(),
  label: z.string().default('dsh').description('Label name for both sources.').volatile(),
  workerPreset: z.string().default('ptc').description('Agent preset for new worker sessions.').volatile(),
  workerProvider: z.string().default('openai-codex').description('Model provider for worker sessions.').volatile(),
  workerModel: z.string().default('gpt-6.3-astra').description('Model ID for worker sessions.').volatile(),
  workerEffort: z.string().default('').description('Thinking effort for worker sessions.').volatile(),
  workerInstructions: z.string().default(DEFAULT_WORKER_PROMPT).description('Reply instructions for every worker request.').volatile(),
})

const arg = (config, name, fallback) => {
  const field = config[name]
  const value = typeof field?.get === 'function' ? field.get() : field
  return value === undefined ? fallback : value
}

export async function apply(ctx, config = {}) {
  installScratch(ctx)
  const logger = ctx.logger ?? console
  // DSH locks a session’s preset ID after its first turn. Keep old histories resumable.
  const { parseEntryYaml } = require('@deepseek-ai/cordis-plugin-include')
  const { content } = await ctx.agentPresets.readDocument('ptc')
  const unregister = await ctx.agentPresets.register({
    id: 'async', name: 'Async replies (legacy)', order: 50, plugins: parseEntryYaml(content),
  })
  ctx.effect(() => unregister)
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
      workspaceId, preset: String(arg(config, 'workerPreset', 'ptc')),
      provider: String(arg(config, 'workerProvider', 'openai-codex')),
      model: String(arg(config, 'workerModel', 'gpt-6.3-astra')),
      reasoningEffort: arg(config, 'workerEffort', ''),
      timeoutMs: Number(arg(config, 'timeoutMinutes', 15)) * 60_000, logger,
    })
    service.instructions = String(arg(config, 'workerInstructions', DEFAULT_WORKER_PROMPT) ?? '')
  }
  ctx.effect(() => {
    service.start(() => arg(config, 'intervalMinutes', 1))
    return () => service.stop()
  })
}
