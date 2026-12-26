// The live layer in the browser, on the socket `@druxt-contrib/sockets`
// opens. Everything here is this visitor's own:
//
// - A demo session. A link with `?session=CODE` joins it, and the code stays
//   with the tab; the demo bar shows it. An order placed in the tab is
//   reported to the session, proven by the cart token that owns it.
// - An order room. The order page follows its order, proven the same way,
//   and hears the state Drupal gives it.
// - A product room. The product page hears how many people have it open,
//   and how many carts hold it. Counts, nothing else.
// - A cart room, for shopping together. The owner opens it with the cart's
//   token; a guest who joins with the code is handed that token on the
//   socket and shops the same cart. Members hear each other's changes and
//   the checkout that closes the room.
import Vue from 'vue'
import { cartToken, orderToken, adoptToken, dropToken, lendCart } from '~/store/cart'

const SESSION_KEY = 'druxtDemoSession'
const ROOM_KEY = 'druxtCartRoom'
const THREAD_KEY = 'druxtAssistThread'
const THREAD_SECRET = 'druxtAssistKey'
const CODE = /^[A-Z0-9]{6}$/
// How long opening or joining a room waits for the socket and the hub's answer.
const OPEN_MS = 10000
// How long to wait before asking for a thread the hub could not read.
const RESUME_MS = 5000
const offline = () => Object.assign(new Error('The live connection is down. Try again in a moment.'), { offline: true })

// A join is answered with every number there is, and what it leaves out is gone.
// After that only the numbers that moved are sent.
const merged = (held, sent, all) => ({ ...(all ? {} : held), ...(sent || {}) })

export default (context, inject) => {
  const { $sockets, $druxtDemo, app, store } = context
  if (!$sockets) return

  const storage = (fn) => {
    try {
      return fn(window.sessionStorage)
    } catch (e) {
      return null
    }
  }

  let session = storage((s) => s.getItem(SESSION_KEY)) || ''

  const setSession = (code) => {
    const previous = session
    session = CODE.test(code || '') ? code : ''
    if (previous && previous !== session) $sockets.leave(`session:${previous}`)
    storage((s) => (session ? s.setItem(SESSION_KEY, session) : s.removeItem(SESSION_KEY)))
    if ($druxtDemo && $druxtDemo.setSession) $druxtDemo.setSession(session)
    if (session) $sockets.join(`session:${session}`)
  }

  // The session's errors: it has ended, or never was.
  $sockets.on('error', (message) => {
    if (session && message.channel === `session:${session}`) setSession('')
  })

  // The cart room this tab is in, if any.
  const room = Vue.observable({
    code: '',
    owner: '',
    you: '',
    guest: false,
    members: [],
    names: {},
    added: {},
    lastChange: null,
    closed: null,
    error: '',
  })

  const channelOf = () => `cart:${room.code}`
  // The token of the room's cart.
  let roomToken = ''

  // What the room is still to hear. A message on a closed or closing socket is
  // lost without a word, so each waits for the hub to send it back, and is sent
  // again when the tab is back in the room.
  let untold = {}
  const tellRoom = (type, payload) => {
    const { times = 0 } = untold[type] || {}
    untold[type] = { payload, times: times + 1 }
    if ($sockets.state.connected) $sockets.send(type, channelOf(), payload)
  }
  const heardBack = (type) => {
    if (untold[type] && --untold[type].times < 1) delete untold[type]
  }

  const resetRoom = () => {
    untold = {}
    Object.assign(room, {
      code: '',
      owner: '',
      guest: false,
      members: [],
      names: {},
      added: {},
      lastChange: null,
      closed: null,
      error: '',
    })
    storage((s) => s.removeItem(ROOM_KEY))
  }

  const endRoom = () => {
    if (room.code) $sockets.leave(channelOf())
    resetRoom()
  }

  const remember = () => storage((s) => s.setItem(ROOM_KEY, JSON.stringify({ code: room.code, guest: room.guest })))

  $sockets.on('members', (m) => {
    if (!room.code || m.channel !== channelOf()) return
    room.members = m.payload.members
    room.you = $sockets.state.id
    const names = { ...room.names }
    for (const member of m.payload.members) names[member.id] = member.name
    room.names = names
  })

  $sockets.on('changed', (m) => {
    if (!room.code || m.channel !== channelOf()) return
    const { by, byName, what } = m.payload
    room.names = { ...room.names, [by]: byName }
    if (what && what.title) room.added = { ...room.added, [what.title]: by }
    if (by === $sockets.state.id) return heardBack('changed')
    room.lastChange = { by, byName, what, at: Date.now() }
    store.dispatch('cart/load')
  })

  $sockets.on('closed', (m) => {
    if (!room.code || m.channel !== channelOf()) return
    untold = {}
    room.closed = { number: m.payload.number, by: m.payload.by, byName: m.payload.byName, at: Date.now() }
    // The room's token bought this order and buys nothing else.
    store.dispatch('cart/placed', m.payload.uuid)
  })

  // Not checked now is checked before the next cart is filled.
  const settle = () => store.dispatch('cart/settle').catch(() => {})

  // Back to a cart of this browser's own, read again so that the page shows it.
  // The room may have ended because its order was placed unheard.
  const ownCart = async () => {
    dropToken()
    await settle()
    return store.dispatch('cart/load')
  }

  $sockets.on('error', (m) => {
    if (room.code && m.channel === channelOf() && /ended/.test(m.payload.message)) {
      resetRoom()
      room.error = m.payload.message
      ownCart()
    }
  })

  // The hub answers every join with the token, and a new connection joins the
  // room again. From here each change is heard, so one missed before it is read.
  $sockets.on('token', (m) => {
    if (!room.code || room.closed || m.channel !== channelOf()) return
    store.dispatch('cart/load')
    const waiting = untold
    untold = {}
    for (const type of Object.keys(waiting)) tellRoom(type, waiting[type].payload)
  })

  // What this tab changes, the room hears. The store says so when Drupal has
  // taken a change, so a card, the product page and the cart page all count.
  store.subscribeAction((action) => {
    if (action.type !== 'cart/changed' || !room.code) return
    const what = action.payload
    if (room.closed || cartToken() !== roomToken) {
      // The room's cart was bought, so this item started a cart of its own.
      if (what.verb === 'added') endRoom()
      return
    }
    if (what.verb === 'added') room.added = { ...room.added, [what.title]: $sockets.state.id }
    tellRoom('changed', { what })
  })

  // Joins still waiting for the hub, by code: the saved room and an invitation
  // to it are one join.
  const joining = {}

  // The assist conversation this tab holds: the thread lives on the hub and
  // in Drupal; the panel renders what arrives here.
  const thread = Vue.observable({
    code: '',
    state: 'concierge',
    operatorName: '',
    turns: [],
    waitingSince: 0,
    error: '',
  })
  const threadChannel = () => `assist:${thread.code}`
  const threadListeners = []
  // The key the hub gave with the code: it makes this tab the visitor. Kept
  // out of the observable, so nothing renders it.
  let threadKey = ''
  let resuming
  const resume = () => {
    if (thread.code && threadKey) $sockets.send('resume', threadChannel(), { key: threadKey })
  }
  const forget = () => {
    thread.code = ''
    threadKey = ''
    storage((s) => {
      s.removeItem(THREAD_KEY)
      s.removeItem(THREAD_SECRET)
    })
  }
  // A new identity after a hub restart is a stranger until it shows the key.
  $sockets.on('hello', resume)

  $sockets.on('thread', (m) => {
    if (!thread.code || m.channel !== threadChannel()) return
    thread.state = m.payload.state
    thread.operatorName = m.payload.operatorName || ''
    thread.turns = m.payload.turns || []
    thread.waitingSince = m.payload.state === 'waiting' ? m.payload.waitingSince || Date.now() : 0
    threadListeners.forEach((fn) => fn('thread', m.payload))
  })
  $sockets.on('turn', (m) => {
    if (!thread.code || m.channel !== threadChannel()) return
    thread.turns = [...thread.turns, m.payload]
    threadListeners.forEach((fn) => fn('turn', m.payload))
  })
  $sockets.on('operator', (m) => {
    if (!thread.code || m.channel !== threadChannel()) return
    thread.state = 'with_operator'
    thread.operatorName = m.payload.name
    thread.waitingSince = 0
    threadListeners.forEach((fn) => fn('operator', m.payload))
  })
  $sockets.on('state', (m) => {
    if (!thread.code || m.channel !== threadChannel()) return
    thread.state = m.payload.state
    thread.waitingSince = m.payload.state === 'waiting' ? Date.now() : 0
    threadListeners.forEach((fn) => fn('state', m.payload))
  })
  $sockets.on('handback', (m) => {
    if (!thread.code || m.channel !== threadChannel()) return
    thread.state = 'concierge'
    thread.operatorName = ''
    threadListeners.forEach((fn) => fn('handback', m.payload))
  })
  $sockets.on('error', (m) => {
    if (thread.code && m.channel === threadChannel() && /ended/.test(m.payload.message)) {
      live.resetConversation()
      threadListeners.forEach((fn) => fn('ended', m.payload))
    }
    // Nobody can come: the shopper stays with the concierge.
    if (thread.code && m.channel === threadChannel() && /No operator session/.test(m.payload.message)) {
      threadListeners.forEach((fn) => fn('refused', m.payload))
    }
    // Drupal is away and the hub could not read the thread: ask again, and
    // keep the key for when it can.
    if (thread.code && m.channel === threadChannel() && /cannot be read/.test(m.payload.message)) {
      clearTimeout(resuming)
      resuming = setTimeout(resume, RESUME_MS)
    }
  })

  // The catalogue's live numbers: carts per product, stock per SKU. One
  // room for the whole catalogue, joined once, so a card never counts as a
  // visitor looking at every product.
  const catalogue = Vue.observable({ carts: {}, stock: {}, arrived: {}, joined: false })
  $sockets.on('carts', (m) => {
    if (m.channel === 'catalogue:live') catalogue.carts = merged(catalogue.carts, m.payload.counts, m.payload.all)
  })
  $sockets.on('stock', (m) => {
    if (m.channel === 'catalogue:live') catalogue.stock = merged(catalogue.stock, m.payload.levels, m.payload.all)
  })
  // A product arrived or changed in Drupal: the catalogue reads itself again
  // and remembers what is new, so a card can say so.
  $sockets.on('products', async (m) => {
    if (m.channel !== 'catalogue:live') return
    const { items, read } = store.state.catalogue
    const before = new Set(items.map((i) => i.id))
    await store.dispatch('catalogue/reload')
    // With no catalogue read before, there is nothing to tell a new one from.
    if (!read) return
    const arrived = { ...catalogue.arrived }
    for (const item of store.state.catalogue.items) if (!before.has(item.id)) arrived[item.id] = Date.now()
    catalogue.arrived = arrived
  })

  const live = {
    get session() {
      return session
    },

    room,
    thread,
    catalogue,

    /** Hear the catalogue's numbers; joined once and kept for the tab. */
    watchCatalogue() {
      if (catalogue.joined) return
      catalogue.joined = true
      $sockets.join('catalogue:live')
    },

    /** Hear the thread's events: `fn(type, payload)`. Returns the stop. */
    onThread(fn) {
      threadListeners.push(fn)
      return () => {
        const i = threadListeners.indexOf(fn)
        if (i !== -1) threadListeners.splice(i, 1)
      }
    },

    /** The conversation for this tab: kept one, or a new one on the hub. */
    openConversation(route) {
      if (thread.code) return Promise.resolve(thread.code)
      const kept = storage((s) => s.getItem(THREAD_KEY))
      const keptKey = storage((s) => s.getItem(THREAD_SECRET))
      if (kept && CODE.test(kept) && keptKey) {
        thread.code = kept
        threadKey = keptKey
        $sockets.join(threadChannel())
        resume()
        return Promise.resolve(kept)
      }
      return new Promise((resolve, reject) => {
        const ask = () => $sockets.send('open', 'assist:new', { session, route })
        const done = () => {
          clearTimeout(timer)
          offHello()
          offCode()
          offError()
          $sockets.leave('assist:new')
        }
        const timer = setTimeout(() => {
          done()
          reject(offline())
        }, OPEN_MS)
        // What is sent on a closed socket is lost, so a new connection asks.
        const offHello = $sockets.on('hello', ask)
        const offCode = $sockets.on('conversation', (m) => {
          if (m.channel !== 'assist:new') return
          done()
          thread.code = m.payload.code
          threadKey = m.payload.key || ''
          storage((s) => {
            s.setItem(THREAD_KEY, thread.code)
            s.setItem(THREAD_SECRET, threadKey)
          })
          $sockets.join(threadChannel())
          resume()
          resolve(thread.code)
        })
        const offError = $sockets.on('error', (m) => {
          if (m.channel !== 'assist:new') return
          done()
          reject(new Error(m.payload.message))
        })
        $sockets.join('assist:new')
        ask()
      })
    },

    /** One turn of the thread, by the visitor or relayed from the concierge. Whether it went out. */
    turn(author, text, picks, extra = {}) {
      if (!thread.code) return false
      return $sockets.send('turn', threadChannel(), { author, text, picks, ...extra })
    },

    /** Ask for a person; the consoles of the session this tab is in hear it. Whether it went out. */
    wait() {
      return !!thread.code && $sockets.send('wait', threadChannel(), { session })
    },

    /** Take that back. Whether it went out. */
    cancelWait() {
      return !!thread.code && $sockets.send('cancel', threadChannel(), {})
    },

    /** A fresh conversation: the old code is left behind. */
    resetConversation() {
      if (thread.code) $sockets.leave(threadChannel())
      forget()
      thread.state = 'concierge'
      thread.operatorName = ''
      thread.turns = []
      thread.waitingSince = 0
    },

    /** The order this tab placed, for the session's console. */
    placed(uuid) {
      if (!session || !uuid) return
      $sockets.send('placed', `session:${session}`, { uuid, token: orderToken(uuid) })
    },

    /** The order this tab placed, for the cart room it shops in. */
    placedInRoom(uuid) {
      if (!room.code || !uuid) return
      tellRoom('placed', { uuid })
    },

    /** Open a room on this tab's cart. Resolves with the code. */
    openRoom() {
      return new Promise((resolve, reject) => {
        const ask = () => $sockets.send('open', 'cart:new', { token: cartToken(), order: store.getters['cart/orderId'] })
        const done = () => {
          clearTimeout(timer)
          offHello()
          offRoom()
          offError()
          $sockets.leave('cart:new')
        }
        const timer = setTimeout(() => {
          done()
          reject(offline())
        }, OPEN_MS)
        // What is sent on a closed socket is lost, so a new connection asks.
        const offHello = $sockets.on('hello', ask)
        const offRoom = $sockets.on('room', (m) => {
          if (m.channel !== 'cart:new') return
          done()
          untold = {}
          room.code = m.payload.code
          roomToken = cartToken()
          room.owner = $sockets.state.id
          room.you = $sockets.state.id
          room.guest = false
          room.closed = null
          room.error = ''
          remember()
          lendCart(store.getters['cart/orderId'])
          $sockets.join(channelOf())
          resolve(room.code)
        })
        const offError = $sockets.on('error', (m) => {
          if (m.channel !== 'cart:new') return
          done()
          reject(new Error(m.payload.message))
        })
        $sockets.join('cart:new')
        if ($sockets.state.connected) ask()
      })
    },

    /** Join someone's room by code. Resolves once their cart token is this tab's. */
    joinRoom(code) {
      code = String(code || '').toUpperCase()
      if (!CODE.test(code)) return Promise.reject(new Error('A code is six letters and numbers.'))
      if (code === room.code && !room.closed) return Promise.resolve(code)
      if (joining[code]) return joining[code]
      joining[code] = new Promise((resolve, reject) => {
        const channel = `cart:${code}`
        const done = () => {
          clearTimeout(timer)
          delete joining[code]
          offToken()
          offError()
        }
        const timer = setTimeout(() => {
          done()
          $sockets.leave(channel)
          reject(offline())
        }, OPEN_MS)
        const offToken = $sockets.on('token', (m) => {
          if (m.channel !== channel) return
          done()
          if (room.code) $sockets.leave(channelOf())
          adoptToken(m.payload.token, m.payload.order)
          roomToken = cartToken()
          untold = {}
          room.code = code
          room.owner = m.payload.owner
          room.you = $sockets.state.id
          room.guest = m.payload.owner !== $sockets.state.id
          room.closed = null
          room.error = ''
          remember()
          store.dispatch('cart/load')
          resolve(code)
        })
        const offError = $sockets.on('error', (m) => {
          if (m.channel !== channel) return
          done()
          $sockets.leave(channel)
          reject(new Error(m.payload.message))
        })
        $sockets.join(channel)
      })
      return joining[code]
    },

    /** Leave the room. A guest's tab goes back to a cart of its own. */
    leaveRoom() {
      endRoom()
      dropToken()
      return store.dispatch('cart/load')
    },

    /**
     * Follow an order: `fn({ uuid, number, state })` on each state the hub
     * gives, `onError(message)` if the order is not this browser's. Returns a
     * function that stops following.
     */
    follow(uuid, fn, onError = () => {}) {
      const channel = `order:${uuid}`
      const offState = $sockets.on('order:state', (m) => m.channel === channel && fn(m.payload))
      const offError = $sockets.on('error', (m) => m.channel === channel && onError(m.payload.message))
      const claim = () => $sockets.send('claim', channel, { token: orderToken(uuid) })
      $sockets.join(channel)
      claim()
      // A reconnect rejoins the room but the proof is per connection.
      const offHello = $sockets.on('hello', claim)
      return () => {
        offState()
        offError()
        offHello()
        $sockets.leave(channel)
      }
    },

    /**
     * Who else has a product open, and how many carts hold it:
     * `fn({ looking, carts })` whenever either changes. Returns a function
     * that leaves the room.
     */
    watch(uuid, fn) {
      const channel = `product:${uuid}`
      const counts = { looking: 0, carts: 0, stock: {} }
      const off = [
        $sockets.on('stock', (m) => {
          if (m.channel !== channel) return
          counts.stock = merged(counts.stock, m.payload.levels, m.payload.all)
          fn({ ...counts })
        }),
        $sockets.on('looking', (m) => {
          if (m.channel !== channel) return
          counts.looking = m.payload.count
          fn({ ...counts })
        }),
        $sockets.on('carts', (m) => {
          if (m.channel !== channel) return
          counts.carts = m.payload.count
          fn({ ...counts })
        }),
      ]
      $sockets.join(channel)
      return () => {
        off.forEach((f) => f())
        $sockets.leave(channel)
      }
    },
  }

  inject('live', live)

  // The session link: `?session=CODE` on any page. The badge appears once the
  // page has hydrated, so the server's markup and the browser's agree. A
  // room this tab was in is rejoined the same way, and `?join=CODE` on the
  // cart page joins someone's.
  const fromRoute = (route) => {
    const code = String((route.query || {}).session || '').toUpperCase()
    if (CODE.test(code) && code !== session) setSession(code)
    const join = String((route.query || {}).join || '').toUpperCase()
    if (CODE.test(join) && join !== room.code) live.joinRoom(join).catch((error) => (room.error = error.message))
  }
  if (app.router) app.router.afterEach(fromRoute)
  const start = () => {
    const kept = storage((s) => s.getItem(ROOM_KEY))
    if (kept) {
      try {
        const { code } = JSON.parse(kept)
        if (CODE.test(code || '')) {
          const rejoin = () =>
            live.joinRoom(code).catch((error) => {
              // Unless an invitation has put the tab in another room since.
              if (room.code) return
              if (error.offline) {
                // The room may still be there. The next connection asks again.
                const off = $sockets.on('hello', () => {
                  off()
                  if (!room.code) rejoin()
                })
                return
              }
              resetRoom()
              ownCart()
            })
          rejoin()
        }
      } catch (e) {
        storage((s) => s.removeItem(ROOM_KEY))
      }
    } else settle()
    fromRoute(context.route)
    if (session) setSession(session)
  }
  if (window.onNuxtReady) window.onNuxtReady(start)
  else start()
}
