import WebhookRuntime from '@deepseek-ai/dsh-webhook'
import * as github from '@deepseek-ai/dsh-webhook-github'
import { handleTodoist } from './todoist-hook.js'

export const name = 'async-webhooks'
export const inject = ['webServer', 'credentials']

export function apply(ctx) {
  ctx.plugin(WebhookRuntime)
  ctx.plugin(github, {
    source: 'dsh-async', path: '/github', secretEnv: 'DSH_GITHUB_WEBHOOK_SECRET', maxBodyBytes: 1048576,
  })
  ctx.inject(['webhookRuntime'], child => {
    child.effect(() => child.webServer.register({
      kind: 'exact', auth: 'anonymous', path: '/todoist',
      handler: (req, res) => handleTodoist(child, req, res),
    }))
  })
}
