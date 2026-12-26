/**
 * `POST /_assist`: the concierge. The route holds the model key, builds the
 * catalogue the picks are checked against, asks the model within its caps,
 * and otherwise answers from the scripted matcher. The browser never sees
 * which, beyond `source`.
 */
const fetch = require('../fetch')
const { cachedCatalogue } = require('./catalogue')
const { askModel } = require('./model')
const { match, CHIPS } = require('./matcher')

const MESSAGE_MAX = 500

const readJson = (req, limit = 64 * 1024) =>
  new Promise((resolve) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > limit) req.destroy()
    })
    req.on('end', () => {
      try {
        // JSON that is not an object (`null`, a number) asks nothing, as bad JSON does.
        const data = JSON.parse(body || '{}')
        resolve(data && typeof data === 'object' ? data : {})
      } catch {
        resolve({})
      }
    })
  })

/** A field of the question, which is text or nothing. */
const textOf = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')

/**
 * Whether an address is on a private network, where a router in front is: the
 * private, shared, loopback and link-local ranges, in either version of IP.
 */
const isPrivate = (address) => {
  const a = String(address || '').toLowerCase().replace(/^::ffff:/, '')
  if (a.includes(':')) return a === '::1' || /^f[cd]|^fe[89ab]/.test(a)
  const [first, second] = a.split('.').map(Number)
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127)
  )
}

/** Who may ask the model: by address a minute, by conversation, by day. */
const createCaps = ({ perMinute, perConversation, perDay, now }) => {
  const byAddress = new Map()
  const byConversation = new Map()
  let day = { key: '', count: 0 }
  return {
    allow(address, conversation) {
      const t = now()
      const recent = (byAddress.get(address) || []).filter((at) => t - at < 60000)
      if (recent.length >= perMinute) return false
      recent.push(t)
      byAddress.set(address, recent)
      if (byAddress.size > 5000) byAddress.delete(byAddress.keys().next().value)
      const key = new Date(t).toISOString().slice(0, 10)
      if (day.key !== key) day = { key, count: 0 }
      if (day.count >= perDay) return false
      if (conversation) {
        const used = byConversation.get(conversation) || 0
        if (used >= perConversation) return false
        byConversation.set(conversation, used + 1)
        if (byConversation.size > 5000) byConversation.delete(byConversation.keys().next().value)
      }
      day.count += 1
      return true
    },
  }
}

const createAssistRoute = ({
  drupalUrl,
  apiKey = process.env.ANTHROPIC_API_KEY,
  model = process.env.ASSIST_MODEL,
  fetch: request = fetch,
  now = Date.now,
  limits = {},
  // Whether a router in front adds the address it saw, as Lagoon's does.
  proxied = Boolean(process.env.LAGOON_ROUTE),
  log = (m) => process.stdout.write(`assist: ${m}\n`),
} = {}) => {
  const catalogue = cachedCatalogue(drupalUrl, { fetch: request, now, log })
  const caps = createCaps({
    perMinute: limits.perMinute || 10,
    perConversation: limits.perConversation || 12,
    perDay: limits.perDay || Number(process.env.ASSIST_DAILY_CAP) || 300,
    now,
  })

  const answerTo = async (req, reply) => {
    if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' })
    const data = await readJson(req)
    const message = textOf(data.message, MESSAGE_MAX)
    const conversation = textOf(data.conversation, 64)
    // Lagoon's router adds the address it saw at the end of X-Forwarded-For,
    // and anything before that is the client's to write. The console passes
    // the header on as it came. With no router in front the whole header is
    // the client's, so the socket's address counts. So it does for a request
    // from a public address, which did not come through the router.
    const peer = String(req.socket?.remoteAddress || '')
    const forwarded = String((proxied && isPrivate(peer) && (req.headers || {})['x-forwarded-for']) || '')
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean)
    const address = forwarded.length ? forwarded[forwarded.length - 1] : peer
    const lines = await catalogue()

    let answer = null
    if (apiKey && message && caps.allow(address, conversation)) {
      answer = await askModel({ message, catalogue: lines, apiKey, model, fetch: request, log })
    }
    if (answer) return reply(200, { ...answer, source: 'model', chips: CHIPS })
    const scripted = match(message, lines)
    return reply(200, { note: scripted.note, picks: scripted.picks, source: 'scripted', bucket: scripted.bucket, chips: CHIPS })
  }

  return async (req, res) => {
    const reply = (status, body) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify(body))
    }
    // Nothing waits for this promise, so a rejection would end the process.
    try {
      await answerTo(req, reply)
    } catch (error) {
      log(`not answered: ${error.message}`)
      if (!res.headersSent) reply(500, { error: 'not_answered' })
    }
  }
}

module.exports = { createAssistRoute, createCaps, MESSAGE_MAX }
