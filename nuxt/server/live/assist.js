/**
 * Assist conversations on the hub.
 *
 * A visitor opens a conversation on `assist:new` and gets a code; the thread
 * lives on `assist:<code>`. Every turn the visitor's panel makes, its own and
 * the concierge's, comes here as `turn` and is written to Drupal as a `chat`
 * message, so the thread survives a reload: a `resume` replays it. `wait`
 * asks for a person; the consoles on the visitor's session hear it with the
 * transcript. Until then they hear that the thread is there, and none of its
 * words, and nobody can claim it. A console `claim`s with an operator token, joins the room, and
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
 * restarts still knows it. A thread the hub let go of is read from Drupal
 * only for the key's holder or an operator.
 *
 * The hub decides and tells its clients at once, and what Drupal has yet to
 * hear is written after, a thread's writes one at a time. So a slow Drupal
 * holds nobody up, and no late write undoes a newer one.
 */
const { createHmac, randomUUID, timingSafeEqual } = require('crypto')
const { roomCode, isCode } = require('./code')
const { visits } = require('./visits')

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
// Conversations one client may open in a minute: each is a write to Drupal.
const OPENS_PER_MINUTE = 10
// And all of them together, however many clients ask.
const ALL_OPENS_PER_MINUTE = 120
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/**
 * The page a shopper is on, for the operator to see. An invitation to a cart
 * or a session opens it to whoever has the code, so those stay out.
 */
const routeOf = (value) => {
  const [path, query = ''] = String(value || '').split('#')[0].split('?')
  const params = new URLSearchParams(query)
  params.delete('join')
  params.delete('session')
  const rest = params.toString()
  return (rest ? `${path}?${rest}` : path).slice(0, 200)
}

/** What Drupal keeps of a thread beside its turns. */
const recordOf = (t) => ({ field_session: t.session, field_state: t.state })
const sameRecord = (a, b) => !!a && a.field_session === b.field_session && a.field_state === b.field_state

const assistHandler = ({ drupal, drupalUrl, accountOf, registry, rand, secret, idleMax = IDLE_MAX, owedMax = OWED_MAX, retryMs = RETRY_MS, log = () => {} } = {}) => {
  if (!secret) throw new Error('assist: a secret signs the visitor keys')
  const threads = new Map()
  const recovering = new Map()
  const codes = new Set()
  // Console client ids watching a session's threads.
  const watchers = new Map()
  const following = visits()
  // When each client opened its latest conversations.
  const opens = new WeakMap()
  // And everybody's, for the limit they share.
  let opened = []
  // The last writes of threads the hub let go of, by code.
  const ending = new Map()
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

  // What a console hears of a thread: its words only once a person was asked for.
  const summary = (t) => ({
    code: t.code,
    asked: !!t.asked,
    session: t.session,
    state: t.state,
    operatorName: t.operatorName || '',
    question: (t.asked && [...t.turns].reverse().find((x) => x.author === 'visitor')?.body) || '',
    turns: t.asked ? t.turns : [],
    messages: t.turns.length,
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

  // Each write names its own id, so one Drupal took without the hub hearing
  // so is a conflict the second time, not a second copy. Whether it is new.
  const create = async (path, data) => {
    try {
      await drupal.post(path, { data })
      return true
    } catch (error) {
      if (error.status !== 409) throw error
      return false
    }
  }

  /** Whether Drupal does not have a thread in full yet. */
  const owed = (t) => !t.id || !sameRecord(t.written, recordOf(t)) || t.unsaved.length > 0

  // What Drupal does not have yet: the conversation, its latest state, then
  // its turns in order. The thread can change during a write, so each round
  // looks again.
  const write = async (t) => {
    try {
      while (!t.gone && owed(t)) {
        const record = recordOf(t)
        if (!t.id) {
          const created = await create('/jsonapi/message/conversation', {
            type: 'message--conversation',
            id: t.uuid,
            attributes: { field_code: t.code, ...record },
          })
          t.id = t.uuid
          // One that Drupal had is from an earlier try, with the state of then.
          t.written = created ? record : null
          continue
        }
        if (!sameRecord(t.written, record)) {
          // A write that fails may still have been taken.
          t.written = null
          await drupal.patch(`/jsonapi/message/conversation/${t.id}`, {
            data: { type: 'message--conversation', id: t.id, attributes: record },
          })
          t.written = record
          continue
        }
        const turn = t.unsaved[0]
        await create('/jsonapi/message/chat', {
          type: 'message--chat',
          id: turn.ref,
          attributes: { field_author: turn.author, field_body: turn.body, field_picks: turn.picks ? JSON.stringify(turn.picks) : '' },
          relationships: { field_conversation: { data: { type: 'message--conversation', id: t.id } } },
        })
        // The queue can have let go of it while it was written.
        t.unsaved = t.unsaved.filter((x) => x !== turn)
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
        if (t.gone) return
        if (!t.failures) return owed(t) ? save(t) : prune()
        prune()
        if (t.gone) return
        t.retry = setTimeout(() => save(t), Math.min(retryMs * t.failures, RETRY_MAX))
        // A hub that stops does not wait for it.
        if (t.retry.unref) t.retry.unref()
      })
    }
    return t.saving
  }

  // A replay shows the latest turns, so the oldest past that number are not owed.
  const persistTurn = (t, turn) => {
    t.unsaved.push(turn)
    if (t.unsaved.length > TURNS_MAX) t.unsaved.shift()
    return save(t)
  }

  // A thread somebody is in, or that waits for a person on an open session.
  const inUse = (t) => t.visitor || t.operator || (t.state === 'waiting' && registry.get(t.session))

  /** Let go of the threads left longest ago. Drupal brings a written one back. */
  const prune = () => {
    const idle = [...threads.values()].filter((t) => !inUse(t))
    const oldest = (list, max) => list.slice(0, Math.max(0, list.length - max))
    for (const t of oldest(idle.filter((x) => !owed(x)), idleMax)) threads.delete(t.code)
    for (const t of oldest(idle.filter(owed), owedMax)) {
      clearTimeout(t.retry)
      threads.delete(t.code)
      // It writes no more, and the thread is not read back during its last write.
      t.gone = true
      if (t.saving) ending.set(t.code, t.saving.then(() => ending.delete(t.code)))
      log(`conversation ${t.code}: let go of before Drupal had it`)
    }
  }

  /**
   * The thread goes back to the concierge. An operator can take it again when
   * the console went away, but not once the thread was handed back.
   */
  const giveBack = (hub, t, { asked = false } = {}) => {
    t.asked = asked
    t.operator = null
    t.operatorName = ''
    t.state = 'concierge'
    tell(hub, t, 'handback', { code: t.code })
    tellWatchers(hub, t.session, 'assist:thread', summary(t))
    return save(t)
  }

  /**
   * A thread the hub forgot (a restart): Drupal still has it. Null when Drupal
   * does not, and an error when Drupal cannot say.
   */
  const recover = async (code) => {
    try {
      await ending.get(code)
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
        // The id is the name its sender gave it, so a tab knows its own.
        ref: c.id,
      }))
      const session = row.attributes.field_session || ''
      // Nobody can answer a wait whose session is over, so the visitor may ask again.
      const waiting = row.attributes.field_state === 'waiting' && !!registry.get(session)
      const t = {
        id: row.id,
        written: { field_session: session, field_state: row.attributes.field_state },
        code,
        session,
        state: waiting ? 'waiting' : row.attributes.field_state === 'closed' ? 'closed' : 'concierge',
        // The operator's console may be back for it.
        asked: waiting || (row.attributes.field_state === 'with_operator' && !!registry.get(session)),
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
      // A wait or an operator from before is over, and Drupal hears so.
      if (owed(t)) save(t)
      else prune()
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

    // Joining tells nothing and reads nothing: the visitor sends its key in
    // `resume`, and an operator `claim`s.
    join(hub) {
      hubApi = hub
    },

    leave(hub, channel, client) {
      const code = channel.slice('assist:'.length)
      if (code === 'new') {
        following.leave(client, channel)
        for (const set of watchers.values()) set.delete(client.id)
        for (const t of threads.values()) {
          // A console that stops following has signed out, or its session is
          // over: the threads it claimed go back, from before a reload as well.
          if (t.operator === client.id) giveBack(hub, t, { asked: true })
          // A visitor that left before its code came never joins the thread.
          const joined = hub.members(channel.replace('new', t.code)).some((m) => m.id === client.id)
          if (t.visitor === client.id && !joined) t.visitor = null
        }
        prune()
        return
      }
      const t = threads.get(code)
      if (!t) return
      if (t.visitor === client.id) t.visitor = null
      if (t.operator === client.id) giveBack(hub, t, { asked: true })
      // The one left last goes last.
      if (threads.delete(code)) threads.set(code, t)
      prune()
    },

    async message(hub, channel, client, type, payload = {}) {
      hubApi = hub
      const code = channel.slice('assist:'.length)
      // A console leaves `assist:new` when it signs out, and what it asked for
      // before that is over, even when Drupal answers later.
      const signedIn = following.start(client, 'assist:new')

      if (code === 'new') {
        // A visitor's panel opens a conversation.
        if (type === 'open') {
          const since = Date.now() - 60000
          const recent = (opens.get(client) || []).filter((at) => at > since)
          if (recent.length >= OPENS_PER_MINUTE) return fail(hub, client, channel, 'That is a lot of conversations. Try again in a minute.')
          opened = opened.filter((at) => at > since)
          if (opened.length >= ALL_OPENS_PER_MINUTE) return fail(hub, client, channel, 'The concierge is busy. Try again in a minute.')
          opened.push(Date.now())
          opens.set(client, [...recent, Date.now()])
          const session = isCode(String(payload.session || '')) ? payload.session : ''
          const next = roomCode(codes, rand)
          codes.add(next)
          const t = {
            id: null,
            written: null,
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
            route: routeOf(payload.route),
            visitorName: client.name || '',
          }
          threads.set(next, t)
          // The conversation goes on while Drupal is away, and is written when
          // it is back.
          hub.send(client, 'conversation', channel, { code: next, key: keyOf(next) })
          return save(t)
        }
        // A console follows a session's threads.
        if (type === 'list') {
          const session = String(payload.session || '')
          const account = await accountOf(drupalUrl, payload.token)
          if (!signedIn()) return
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

      // Who it is comes first. Only then is a thread the hub let go of read
      // from Drupal, and for anybody else it is not there.
      let account
      if (type === 'resume' && !holdsKey(code, payload.key)) {
        return fail(hub, client, channel, 'That conversation is not yours, or has ended.')
      }
      if (type === 'claim') {
        account = await accountOf(drupalUrl, payload.token)
        if (!signedIn()) return
        if (!account || !account.roles.includes('operator')) return fail(hub, client, channel, 'Only an operator can claim a thread.')
      }
      const known = threads.has(code) || recovering.has(code)
      if (!known && type !== 'resume' && type !== 'claim') return fail(hub, client, channel, 'This is not your conversation.')
      const t = await found(hub, client, channel, code)
      if (!t) return
      // An operator answers for a session, so its end takes the thread back.
      if (t.operator && !registry.get(t.session)) giveBack(hub, t)
      const joined = hub.members(channel).some((m) => m.id === client.id)

      // The key's holder is the visitor: back after a reload, even while an
      // operator has the thread.
      if (type === 'resume') {
        // It can have left while Drupal was asked.
        if (!joined) return
        if (t.operator !== client.id) t.visitor = client.id
        return hub.send(client, 'thread', channel, threadPayload(t))
      }

      const isOperator = t.operator === client.id
      const isVisitor = !isOperator && t.visitor === client.id

      if (type === 'claim') {
        if (!signedIn()) return
        if (!t.session || !registry.get(t.session)) return fail(hub, client, channel, 'Only an operator on the session can claim its threads.')
        if (!(watchers.get(t.session) || new Set()).has(client.id)) return fail(hub, client, channel, 'Follow the session first.')
        if (!joined) return fail(hub, client, channel, 'Join the thread first.')
        if (t.operator && t.operator !== client.id) return fail(hub, client, channel, `${t.operatorName} has this thread.`)
        // The shopper can have gone back to the concierge meanwhile.
        if (!t.asked) return fail(hub, client, channel, 'The shopper is with the concierge, and has not asked for a person.')
        t.operator = client.id
        t.operatorName = account.name
        t.state = 'with_operator'
        t.waitingSince = 0
        log(`conversation ${code}: claimed by ${account.name}`)
        tell(hub, t, 'operator', { code, name: account.name })
        tellWatchers(hub, t.session, 'assist:thread', summary(t))
        hub.send(client, 'thread', channel, threadPayload(t))
        return save(t)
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
        // The sender's own name for the turn, which is its id in Drupal too, so
        // its panel knows it in a replay. One heard twice is one turn.
        const ref = UUID.test(payload.ref) ? payload.ref : randomUUID()
        if (t.turns.some((x) => x.ref === ref)) return
        const turn = { author, body, picks, at: Date.now(), by: author === 'operator' ? t.operatorName : '', ref }
        t.turns.push(turn)
        if (t.turns.length > TURNS_MAX) t.turns.shift()
        if (payload.route) t.route = routeOf(payload.route)
        if (payload.cartCount !== undefined) t.cartCount = Number(payload.cartCount) || 0
        tell(hub, t, 'turn', { code, ...turn })
        tellWatchers(hub, t.session, 'assist:thread', summary(t))
        return persistTurn(t, turn)
      }

      if (type === 'wait' && isVisitor) {
        // The person asked for is already here.
        if (t.operator) return
        // The session the shopper is in now, which can be a later one than the
        // conversation began in.
        const session = isCode(String(payload.session || '')) ? payload.session : t.session
        if (!session || !registry.get(session)) return fail(hub, client, channel, 'No operator session is open for this visit.')
        if (session !== t.session) {
          tellWatchers(hub, t.session, 'assist:thread', { ...summary(t), state: 'closed' })
          t.session = session
        }
        t.state = 'waiting'
        t.asked = true
        t.waitingSince = Date.now()
        tell(hub, t, 'state', { code, state: t.state })
        tellWatchers(hub, t.session, 'assist:waiting', summary(t))
        return save(t)
      }

      if (type === 'cancel' && isVisitor && t.state === 'waiting') {
        t.state = 'concierge'
        t.asked = false
        t.waitingSince = 0
        tell(hub, t, 'state', { code, state: t.state })
        tellWatchers(hub, t.session, 'assist:thread', summary(t))
        return save(t)
      }

      if (type === 'handback' && isOperator) return giveBack(hub, t)
    },
  }

  Object.defineProperty(handler, 'watchersOf', { value: (session) => watchers.get(session) || new Set(), enumerable: false })
  return handler
}

module.exports = { assistHandler, STATES, AUTHORS }
