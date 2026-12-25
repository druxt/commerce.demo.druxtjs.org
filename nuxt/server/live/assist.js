/**
 * Assist conversations on the hub.
 *
 * A visitor opens a conversation on `assist:new` and gets a code; the thread
 * lives on `assist:<code>`. Every turn the visitor's panel makes, its own and
 * the concierge's, comes here as `turn` and is written to Drupal as a `chat`
 * message, so the thread survives a reload: a join replays it. `wait` asks
 * for a person; the consoles on the visitor's session hear it with the
 * transcript. A console `claim`s with an operator token, joins the room, and
 * from then the visitor's panel stops asking the concierge and the two talk
 * through `turn`. `handback` returns the thread to the concierge.
 *
 * Consoles follow a session's threads by joining `assist:new` and sending
 * `list` with their token and session code.
 *
 * The code names a thread; it does not open one. `open` answers with a key
 * as well, and the visitor's tab sends it in `resume` after joining. Only
 * the key's holder is the visitor, and only the visitor and the operator
 * who claimed the thread hear its turns, so a code read off a screen or a
 * shared link shows nothing. The key is an HMAC of the code, so a hub that
 * restarts still knows it.
 */
const { createHmac, randomUUID, timingSafeEqual } = require('crypto')
const { roomCode, isCode } = require('./code')

const STATES = ['concierge', 'waiting', 'with_operator', 'closed']
const AUTHORS = ['visitor', 'concierge', 'operator']
const BODY_MAX = 2000
const TURNS_MAX = 200
// Threads nobody is in that stay in memory. Drupal has the rest.
const IDLE_MAX = 200
// Threads nobody is in that Drupal does not have in full. They stay for as
// long as it is away, up to a number the hub's memory can hold.
const OWED_MAX = 1000
// A write Drupal did not take is tried again until it does, a little later
// each time and then every five minutes.
const RETRY_MS = 5000
const RETRY_MAX = 5 * 60 * 1000

const assistHandler = ({ drupal, drupalUrl, accountOf, registry, rand, secret, idleMax = IDLE_MAX, owedMax = OWED_MAX, retryMs = RETRY_MS, log = () => {} } = {}) => {
  if (!secret) throw new Error('assist: a secret signs the visitor keys')
  const threads = new Map()
  const recovering = new Map()
  const codes = new Set()
  // Console client ids watching a session's threads.
  const watchers = new Map()
  let hubApi = null

  const fail = (hub, client, channel, message) => hub.send(client, 'error', channel, { message })

  /** The visitor's key for a code. */
  const keyOf = (code) => createHmac('sha256', secret).update(`assist:${code}`).digest('base64url')
  const holdsKey = (code, key) => {
    const want = Buffer.from(keyOf(code))
    const got = Buffer.from(typeof key === 'string' ? key : '')
    return got.length === want.length && timingSafeEqual(got, want)
  }

  /** A thread's event, to its visitor and its operator: never the whole channel. */
  const tell = (hub, t, type, payload) => {
    for (const id of new Set([t.visitor, t.operator])) {
      const client = id && hub.clients.get(id)
      if (client) hub.send(client, type, `assist:${t.code}`, payload)
    }
  }
  const threadPayload = (t) => ({ code: t.code, state: t.state, operatorName: t.operatorName, turns: t.turns, session: t.session, waitingSince: t.waitingSince || 0 })

  // A turn whose picks do not parse keeps its body.
  const picksOf = (value) => {
    try {
      return value ? JSON.parse(value) : undefined
    } catch {
      return undefined
    }
  }

  const summary = (t) => ({
    code: t.code,
    session: t.session,
    state: t.state,
    operatorName: t.operatorName || '',
    question: [...t.turns].reverse().find((x) => x.author === 'visitor')?.body || '',
    turns: t.turns,
    waitingSince: t.waitingSince || 0,
    route: t.route || '',
    cartCount: t.cartCount || 0,
    visitorName: t.visitorName || '',
  })

  const tellWatchers = (hub, session, type, payload) => {
    for (const id of watchers.get(session) || []) {
      const client = hub.clients.get(id)
      if (client) hub.send(client, type, 'assist:new', payload)
    }
  }

  const persistState = async (t) => {
    if (!t.id) return
    try {
      await drupal.patch(`/jsonapi/message/conversation/${t.id}`, {
        data: { type: 'message--conversation', id: t.id, attributes: { field_state: t.state } },
      })
    } catch (error) {
      log(`conversation ${t.code}: state not written: ${error.message}`)
    }
  }

  // Each write names its own id, so one Drupal took without the hub hearing
  // so is a conflict the second time, not a second copy.
  const create = async (path, data) => {
    try {
      await drupal.post(path, { data })
    } catch (error) {
      if (error.status !== 409) throw error
    }
  }

  // What Drupal does not have yet: the conversation, then its turns in order.
  const write = async (t) => {
    try {
      if (!t.id) {
        const state = t.state
        await create('/jsonapi/message/conversation', {
          type: 'message--conversation',
          id: t.uuid,
          attributes: { field_code: t.code, field_session: t.session, field_state: state },
        })
        t.id = t.uuid
        if (t.state !== state) await persistState(t)
      }
      while (t.unsaved.length) {
        const turn = t.unsaved[0]
        await create('/jsonapi/message/chat', {
          type: 'message--chat',
          id: turn.id,
          attributes: { field_author: turn.author, field_body: turn.body, field_picks: turn.picks ? JSON.stringify(turn.picks) : '' },
          relationships: { field_conversation: { data: { type: 'message--conversation', id: t.id } } },
        })
        t.unsaved.shift()
      }
      if (t.failures) log(`conversation ${t.code}: written`)
      t.failures = 0
    } catch (error) {
      t.failures += 1
      if (t.failures === 1) log(`conversation ${t.code}: not written yet: ${error.message}`)
    }
  }

  /** Write what a thread still owes Drupal, one write at a time. */
  const save = (t) => {
    clearTimeout(t.retry)
    t.retry = null
    if (!t.saving) {
      t.saving = write(t).then(() => {
        t.saving = null
        if (!t.failures) return t.unsaved.length ? save(t) : prune()
        prune()
        if (threads.get(t.code) !== t) return
        t.retry = setTimeout(() => save(t), Math.min(retryMs * t.failures, RETRY_MAX))
        // A hub that stops does not wait for it.
        if (t.retry.unref) t.retry.unref()
      })
    }
    return t.saving
  }

  // A replay shows the latest turns, so the oldest past that number are not owed.
  const persistTurn = (t, turn) => {
    t.unsaved.push({ ...turn, id: randomUUID() })
    if (t.unsaved.length > TURNS_MAX) t.unsaved.shift()
    return save(t)
  }

  // A thread somebody is in, or that waits for a person on an open session.
  const inUse = (t) => t.visitor || t.operator || (t.state === 'waiting' && registry.get(t.session))
  // One Drupal does not have in full yet.
  const owed = (t) => !t.id || t.unsaved.length > 0

  /** Let go of the threads left longest ago. Drupal brings a written one back. */
  const prune = () => {
    const idle = [...threads.values()].filter((t) => !inUse(t))
    const oldest = (list, max) => list.slice(0, Math.max(0, list.length - max))
    for (const t of oldest(idle.filter((x) => !owed(x)), idleMax)) threads.delete(t.code)
    for (const t of oldest(idle.filter(owed), owedMax)) {
      clearTimeout(t.retry)
      threads.delete(t.code)
      log(`conversation ${t.code}: let go of before Drupal had it`)
    }
  }

  /** The thread goes back to the concierge. */
  const giveBack = async (hub, t) => {
    t.operator = null
    t.operatorName = ''
    t.state = 'concierge'
    await persistState(t)
    tell(hub, t, 'handback', { code: t.code })
    tellWatchers(hub, t.session, 'assist:thread', summary(t))
  }

  /**
   * A thread the hub forgot (a restart): Drupal still has it. Null when Drupal
   * does not, and an error when Drupal cannot say.
   */
  const recover = async (code) => {
    try {
      const found = await drupal.get(
        `/jsonapi/message/conversation?filter[field_code]=${encodeURIComponent(code)}&fields[message--conversation]=field_code,field_session,field_state`
      )
      const row = (found.data || [])[0]
      if (!row) return null
      // Newest first, a page at a time, so a long thread keeps its latest
      // turns; the id orders turns written in the same second.
      const rows = []
      let next = `/jsonapi/message/chat?filter[field_conversation.field_code]=${encodeURIComponent(code)}&sort=-created,-drupal_internal__mid&fields[message--chat]=field_author,field_body,field_picks,created`
      while (next && rows.length < TURNS_MAX) {
        const page = await drupal.get(next)
        rows.push(...(page.data || []))
        next = ((page.links || {}).next || {}).href
      }
      const turns = rows.slice(0, TURNS_MAX).reverse().map((c) => ({
        author: c.attributes.field_author,
        body: c.attributes.field_body || '',
        picks: picksOf(c.attributes.field_picks),
        at: Date.parse(c.attributes.created) || Date.now(),
      }))
      const session = row.attributes.field_session || ''
      // Nobody can answer a wait whose session is over, so the visitor may ask again.
      const waiting = row.attributes.field_state === 'waiting' && !!registry.get(session)
      const t = {
        id: row.id,
        code,
        session,
        state: waiting ? 'waiting' : row.attributes.field_state === 'closed' ? 'closed' : 'concierge',
        // Drupal does not keep when the wait began, so it counts from the recovery.
        waitingSince: waiting ? Date.now() : 0,
        turns,
        unsaved: [],
        failures: 0,
        visitor: null,
        operator: null,
        operatorName: '',
      }
      threads.set(code, t)
      codes.add(code)
      prune()
      return t
    } catch (error) {
      log(`conversation ${code}: not recovered: ${error.message}`)
      throw error
    }
  }

  // Two calls for a forgotten code share one recovery, so neither replaces
  // the thread the other set up.
  const threadOf = async (code) => {
    if (!isCode(code)) return null
    if (threads.has(code)) return threads.get(code)
    if (!recovering.has(code)) recovering.set(code, recover(code).finally(() => recovering.delete(code)))
    return (await recovering.get(code)) || null
  }

  // The thread, or nothing with the client told why. A thread that has ended
  // is over for good, and one that cannot be read now is worth asking for again.
  const found = async (hub, client, channel, code) => {
    try {
      const t = await threadOf(code)
      if (!t) fail(hub, client, channel, 'That conversation has ended.')
      return t
    } catch {
      fail(hub, client, channel, 'That conversation cannot be read right now.')
      return null
    }
  }

  const handler = {
    threads,

    async join(hub, channel, client) {
      hubApi = hub
      const code = channel.slice('assist:'.length)
      if (code === 'new') return
      // Joining tells nothing: the visitor sends its key in `resume`, and an
      // operator `claim`s.
      await found(hub, client, channel, code)
    },

    leave(hub, channel, client) {
      const code = channel.slice('assist:'.length)
      if (code === 'new') {
        for (const set of watchers.values()) set.delete(client.id)
        return
      }
      const t = threads.get(code)
      if (!t) return
      if (t.visitor === client.id) t.visitor = null
      if (t.operator === client.id) giveBack(hub, t)
      // The one left last goes last.
      if (threads.delete(code)) threads.set(code, t)
      prune()
    },

    async message(hub, channel, client, type, payload = {}) {
      hubApi = hub
      const code = channel.slice('assist:'.length)

      if (code === 'new') {
        // A visitor's panel opens a conversation.
        if (type === 'open') {
          const session = isCode(String(payload.session || '')) ? payload.session : ''
          const next = roomCode(codes, rand)
          codes.add(next)
          const t = {
            id: null,
            uuid: randomUUID(),
            code: next,
            session,
            state: 'concierge',
            turns: [],
            unsaved: [],
            failures: 0,
            visitor: client.id,
            operator: null,
            operatorName: '',
            route: String(payload.route || '').slice(0, 200),
            visitorName: client.name || '',
          }
          threads.set(next, t)
          // The conversation goes on while Drupal is away, and is written when
          // it is back.
          await save(t)
          return hub.send(client, 'conversation', channel, { code: next, key: keyOf(next) })
        }
        // A console follows a session's threads.
        if (type === 'list') {
          const session = String(payload.session || '')
          const account = await accountOf(drupalUrl, payload.token)
          if (!account || !account.roles.includes('operator') || !isCode(session) || !registry.get(session)) {
            return fail(hub, client, channel, 'Only an operator on the session can follow its threads.')
          }
          if (!watchers.has(session)) watchers.set(session, new Set())
          watchers.get(session).add(client.id)
          const list = [...threads.values()].filter((t) => t.session === session && t.state !== 'closed').map(summary)
          return hub.send(client, 'threads', channel, { session, threads: list })
        }
        return
      }

      const t = await found(hub, client, channel, code)
      if (!t) return
      // An operator answers for a session, so its end takes the thread back.
      if (t.operator && !registry.get(t.session)) await giveBack(hub, t)

      // The key's holder is the visitor: back after a reload, even while an
      // operator has the thread.
      if (type === 'resume') {
        if (!holdsKey(code, payload.key)) return fail(hub, client, channel, 'That conversation is not yours, or has ended.')
        if (t.operator !== client.id) t.visitor = client.id
        return hub.send(client, 'thread', channel, threadPayload(t))
      }

      const isOperator = t.operator === client.id
      const isVisitor = !isOperator && t.visitor === client.id

      if (type === 'claim') {
        const account = await accountOf(drupalUrl, payload.token)
        if (!account || !account.roles.includes('operator')) return fail(hub, client, channel, 'Only an operator can claim a thread.')
        if (!t.session || !registry.get(t.session)) return fail(hub, client, channel, 'Only an operator on the session can claim its threads.')
        if (!hub.members(channel).some((m) => m.id === client.id)) return fail(hub, client, channel, 'Join the thread first.')
        if (t.operator && t.operator !== client.id) return fail(hub, client, channel, `${t.operatorName} has this thread.`)
        t.operator = client.id
        t.operatorName = account.name
        t.state = 'with_operator'
        t.waitingSince = 0
        await persistState(t)
        log(`conversation ${code}: claimed by ${account.name}`)
        tell(hub, t, 'operator', { code, name: account.name })
        tellWatchers(hub, t.session, 'assist:thread', summary(t))
        return hub.send(client, 'thread', channel, threadPayload(t))
      }

      if (!isVisitor && !isOperator) return fail(hub, client, channel, 'This is not your conversation.')

      if (type === 'turn') {
        const author = AUTHORS.includes(payload.author) ? payload.author : isOperator ? 'operator' : 'visitor'
        if (isOperator && author !== 'operator') return fail(hub, client, channel, 'An operator speaks as one.')
        if (isVisitor && author === 'operator') return fail(hub, client, channel, 'A visitor is not the operator.')
        if (isVisitor && author === 'concierge' && t.state === 'with_operator') return
        const body = String(payload.text || '').slice(0, BODY_MAX)
        const picks = Array.isArray(payload.picks)
          ? payload.picks.slice(0, 4).map((p) => ({ sku: String(p.sku || '').slice(0, 80), why: String(p.why || '').slice(0, 120) }))
          : undefined
        if (!body && !(picks && picks.length)) return
        // The sender's own name for the turn, so its panel knows it in a replay.
        const ref = typeof payload.ref === 'string' ? payload.ref.slice(0, 40) : undefined
        const turn = { author, body, picks, at: Date.now(), by: author === 'operator' ? t.operatorName : '', ref }
        t.turns.push(turn)
        if (t.turns.length > TURNS_MAX) t.turns.shift()
        if (payload.route) t.route = String(payload.route).slice(0, 200)
        if (payload.cartCount !== undefined) t.cartCount = Number(payload.cartCount) || 0
        persistTurn(t, turn)
        tell(hub, t, 'turn', { code, ...turn })
        tellWatchers(hub, t.session, 'assist:thread', summary(t))
        return
      }

      if (type === 'wait' && isVisitor) {
        // The person asked for is already here.
        if (t.operator) return
        if (!t.session) return fail(hub, client, channel, 'No operator session is open for this visit.')
        t.state = 'waiting'
        t.waitingSince = Date.now()
        await persistState(t)
        tell(hub, t, 'state', { code, state: t.state })
        tellWatchers(hub, t.session, 'assist:waiting', summary(t))
        return
      }

      if (type === 'cancel' && isVisitor && t.state === 'waiting') {
        t.state = 'concierge'
        t.waitingSince = 0
        await persistState(t)
        tell(hub, t, 'state', { code, state: t.state })
        tellWatchers(hub, t.session, 'assist:thread', summary(t))
        return
      }

      if (type === 'handback' && isOperator) await giveBack(hub, t)
    },
  }

  Object.defineProperty(handler, 'watchersOf', { value: (session) => watchers.get(session) || new Set(), enumerable: false })
  return handler
}

module.exports = { assistHandler, STATES, AUTHORS }
