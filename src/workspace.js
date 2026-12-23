import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'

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
