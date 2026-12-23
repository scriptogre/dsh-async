import { createHmac, timingSafeEqual } from 'node:crypto'

export async function handleTodoist(ctx, req, res) {
  const reply = status => res.writeHead(status).end()
  if (req.method !== 'POST') return reply(405)
  const deliveryId = req.headers['x-todoist-delivery-id']
  const signature = req.headers['x-todoist-hmac-sha256']
  if (!deliveryId?.trim() || !signature) return reply(400)
  const secret = await ctx.credentials.resolve('DSH_TODOIST_CLIENT_SECRET')
  if (!secret?.value) return reply(503)

  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 1048576) { req.resume(); return reply(413) }
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  const expected = createHmac('sha256', secret.value).update(body).digest()
  const supplied = Buffer.from(signature, 'base64')
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply(401)

  let payload
  try { payload = JSON.parse(body) } catch { return reply(400) }
  if (!payload?.event_name || !payload.user_id) return reply(400)
  ctx.webhookRuntime.dispatch({
    kind: 'todoist', source: 'dsh-async', deliveryId, receivedAt: Date.now(),
    event: { name: payload.event_name, userId: String(payload.user_id) },
  })
  reply(200)
}
