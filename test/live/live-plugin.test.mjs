import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// The plugin's own imports, as Nuxt resolves them.
const VUE = 'data:text/javascript,export default { observable: (value) => value }'
// The catalogue's query builder, which these tests never call.
const PARAMS = 'data:text/javascript,export class DrupalJsonApiParams {}'
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'vue') return { url: VUE, shortCircuit: true }
    if (specifier === 'drupal-jsonapi-params') return { url: PARAMS, shortCircuit: true }
    if (specifier === '~/store/cart')
      return next(new URL('../../nuxt/store/cart.js', import.meta.url).href, context)
    return next(specifier, context)
  },
})
const { default: plugin } = await import('../../nuxt/plugins/live.client.js')
const { dropToken } = await import('../../nuxt/store/cart.js')
const catalogueStore = await import('../../nuxt/store/catalogue.js')

/** The plugin on a socket that only records, and a store that only records. */
const start = ({ session = {} } = {}) => {
  const handlers = []
  const loads = []
  const sent = []
  const left = []
  const actions = []
  const $sockets = {
    state: { id: 'me', connected: true },
    on: (type, fn) => {
      const entry = { type, fn }
      handlers.push(entry)
      return () => handlers.splice(handlers.indexOf(entry), 1)
    },
    join() {},
    leave: (channel) => left.push(channel),
    send: (type, channel, payload) => sent.push({ type, channel, payload }),
  }
  const store = {
    state: { catalogue: catalogueStore.state() },
    dispatch: async (action) => action === 'cart/load' && loads.push(action),
    subscribeAction: (fn) => actions.push(fn),
    getters: {},
  }
  let live
  globalThis.window = {
    sessionStorage: {
      getItem: (key) => session[key] || null,
      setItem: (key, value) => (session[key] = value),
      removeItem: (key) => delete session[key],
    },
  }
  plugin({ $sockets, store, app: {}, route: {} }, (name, value) => (live = value))
  const hear = (type, channel, payload = {}) =>
    [...handlers]
      .filter((entry) => entry.type === type)
      .forEach((entry) => entry.fn({ type, channel, payload }))
  const change = (verb, title) =>
    actions.forEach((fn) => fn({ type: 'cart/changed', payload: { verb, title } }))
  return { store, live, loads, sent, left, session, $sockets, hear, change }
}

test('a member that reconnects reads the cart once it is back in the room', async () => {
  const { live, loads, hear } = start()
  const token = { token: 'shared', owner: 'them', members: [] }
  const joined = live.joinRoom('ABC234')
  hear('token', 'cart:ABC234', token)
  await joined
  assert.equal(loads.length, 1)

  // The connection is new, but the room is not joined yet: a cart read now
  // could be older than a change the room was told of and this tab was not.
  hear('hello')
  assert.equal(loads.length, 1)
  hear('token', 'cart:ABC234', token)
  assert.equal(loads.length, 2)

  // Another room's answer is not this one's.
  hear('token', 'cart:XYZ789', token)
  assert.equal(loads.length, 2)
})

/** A tab in a room someone else opened. */
const inRoom = async () => {
  const tab = start()
  const joined = tab.live.joinRoom('ABC234')
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them', members: [] })
  await joined
  return tab
}

test('what the room was not told while the connection was down is told once it is back', async () => {
  const tab = await inRoom()
  tab.$sockets.state.connected = false
  tab.change('added', 'Knit Hat')
  tab.live.placedInRoom('order-1')
  assert.deepEqual(tab.sent, [])
  tab.$sockets.state.connected = true
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them' })
  assert.deepEqual(tab.sent, [
    {
      type: 'changed',
      channel: 'cart:ABC234',
      payload: { what: { verb: 'added', title: 'Knit Hat' } },
    },
    { type: 'placed', channel: 'cart:ABC234', payload: { uuid: 'order-1' } },
  ])
  // The hub sends each back to the whole room, and then nothing is left to tell.
  tab.hear('changed', 'cart:ABC234', { by: 'me', what: { verb: 'added', title: 'Knit Hat' } })
  tab.hear('closed', 'cart:ABC234', { uuid: 'order-1', number: '21', by: 'me' })
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them' })
  assert.equal(tab.sent.length, 2)
})

test('a message lost on a closing connection is sent again', async () => {
  const tab = await inRoom()
  // The browser says a closing socket is connected until it has closed.
  tab.change('added', 'Knit Hat')
  tab.change('added', 'Scarf')
  tab.hear('changed', 'cart:ABC234', { by: 'me', what: { verb: 'added', title: 'Knit Hat' } })
  tab.sent.length = 0
  tab.$sockets.state.connected = false
  tab.$sockets.state.connected = true
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them' })
  assert.deepEqual(
    tab.sent.map(({ type, payload }) => [type, payload.what.title]),
    [['changed', 'Scarf']]
  )
})

test('a checkout the hub could not check is told again', async () => {
  const tab = await inRoom()
  tab.live.placedInRoom('order-1')
  tab.hear('error', 'cart:ABC234', { message: 'That order is not this cart.' })
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them' })
  assert.deepEqual(
    tab.sent.map(({ type }) => type),
    ['placed', 'placed']
  )
})

test('what a room was not told is not told to the next one', async () => {
  const tab = await inRoom()
  tab.$sockets.state.connected = false
  tab.change('added', 'Knit Hat')
  tab.live.leaveRoom()
  tab.$sockets.state.connected = true
  const joined = tab.live.joinRoom('XYZ789')
  tab.hear('token', 'cart:XYZ789', { token: 'other', owner: 'them' })
  await joined
  tab.hear('token', 'cart:XYZ789', { token: 'other', owner: 'them' })
  assert.deepEqual(tab.sent, [])
})

test('an item added after the room checked out starts a cart with no closed room on it', async () => {
  const tab = await inRoom()
  tab.hear('closed', 'cart:ABC234', { uuid: 'order-1', number: '21', by: 'them' })
  assert.equal(tab.live.room.closed.number, '21')
  tab.change('added', 'Knit Hat')
  assert.equal(tab.live.room.closed, null)
  assert.equal(tab.live.room.code, '')
  assert.deepEqual(tab.left, ['cart:ABC234'])
  assert.deepEqual(tab.sent, [])
})

test('a join with no answer gives up, and can be tried again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tab = start()
  const joined = tab.live.joinRoom('ABC234')
  t.mock.timers.tick(10000)
  await assert.rejects(joined, /connection is down/)
  assert.deepEqual(tab.left, ['cart:ABC234'])
  const again = tab.live.joinRoom('ABC234')
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them' })
  assert.equal(await again, 'ABC234')
})

test('a saved room is kept while the connection is down, and joined on the next one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const tab = start({ session: { druxtCartRoom: JSON.stringify({ code: 'ABC234' }) } })
  t.mock.timers.tick(10000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(tab.session.druxtCartRoom)
  tab.hear('hello')
  tab.hear('token', 'cart:ABC234', { token: 'shared', owner: 'them' })
  assert.equal(tab.live.room.code, 'ABC234')
})

test("a join replaces the catalogue's numbers, and an update adds to them", () => {
  const { live, hear } = start()
  hear('carts', 'catalogue:live', { counts: { a: 1, b: 2 }, all: true })
  hear('stock', 'catalogue:live', { levels: { hat: 3 }, all: true })
  hear('carts', 'catalogue:live', { counts: { b: 3 } })
  assert.deepEqual(live.catalogue.carts, { a: 1, b: 3 })
  hear('carts', 'catalogue:live', { counts: { b: 3 }, all: true })
  hear('stock', 'catalogue:live', { levels: {}, all: true })
  assert.deepEqual(live.catalogue.carts, { b: 3 })
  assert.deepEqual(live.catalogue.stock, {})
})

test('an item that moved to an own cart before the checkout was heard ends the room in this tab', async () => {
  const tab = await inRoom()
  dropToken()
  tab.change('added', 'Knit Hat')
  assert.equal(tab.live.room.code, '')
  assert.deepEqual(tab.left, ['cart:ABC234'])
  assert.deepEqual(tab.sent, [])
})

// A tab whose reads of the catalogue answer with these products, in turn.
const shelves = (...reads) => {
  const tab = start()
  const catalogue = tab.store.state.catalogue
  const read = () =>
    catalogueStore.mutations.setItems(
      catalogue,
      reads.shift().map((id) => ({ id }))
    )
  tab.store.dispatch = async (action) => {
    if (action !== 'catalogue/reload') return
    catalogueStore.mutations.unload(catalogue)
    read()
  }
  const change = async () => {
    tab.hear('products', 'catalogue:live')
    await new Promise((resolve) => setImmediate(resolve))
    return Object.keys(tab.live.catalogue.arrived)
  }
  return { read, change }
}

test('a product is new only to a tab that had read the catalogue before', async () => {
  const { change } = shelves(['hat', 'mug'], ['hat', 'mug', 'ball'])
  assert.deepEqual(await change(), [])
  assert.deepEqual(await change(), ['ball'])
})

test('the first product in a catalogue that was read empty is new', async () => {
  const { read, change } = shelves([], ['hat'])
  read()
  assert.deepEqual(await change(), ['hat'])
})

test('a conversation asked for on a closed socket is asked for again once it opens', async () => {
  const { live, sent, hear } = start()
  const opened = live.openConversation('/')
  hear('hello')
  const asks = sent.filter((m) => m.type === 'open' && m.channel === 'assist:new')
  assert.equal(asks.length, 2)
  hear('conversation', 'assist:new', { code: 'ABC234', key: 'k' })
  assert.equal(await opened, 'ABC234')
  // Opened, so a later connection shows the key and does not open another.
  hear('hello')
  assert.equal(sent.filter((m) => m.type === 'open' && m.channel === 'assist:new').length, 2)
  assert.equal(sent.filter((m) => m.type === 'resume').length, 2)
})

test('a conversation the hub never opens is given up on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { live, left } = start()
  const opened = live.openConversation('/')
  t.mock.timers.tick(10000)
  await assert.rejects(opened, /live connection is down/)
  assert.deepEqual(left, ['assist:new'])
})

test('a thread the hub cannot read keeps its key and is asked for again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const session = {}
  const { live, sent, hear } = start({ session })
  const opened = live.openConversation('/')
  hear('conversation', 'assist:new', { code: 'ABC234', key: 'k' })
  await opened
  hear('error', 'assist:ABC234', { message: 'That conversation cannot be read right now.' })
  assert.equal(live.thread.code, 'ABC234')
  t.mock.timers.tick(5000)
  assert.equal(sent.filter((m) => m.type === 'resume').length, 2)
})

test('a conversation that has ended is let go of, and the panel hears so', async () => {
  const session = {}
  const { live, left, hear } = start({ session })
  const opened = live.openConversation('/')
  hear('conversation', 'assist:new', { code: 'ABC234', key: 'k' })
  await opened
  hear('operator', 'assist:ABC234', { name: 'Sam' })
  const heard = []
  live.onThread((type) => heard.push(type))
  hear('error', 'assist:ABC234', { message: 'That conversation has ended.' })
  assert.deepEqual(heard, ['ended'])
  assert.equal(live.thread.code, '')
  assert.equal(live.thread.operatorName, '')
  assert.ok(left.includes('assist:ABC234'))
  assert.equal(Object.keys(session).filter((k) => /assist/i.test(k)).length, 0)
})

test('asking for a person nobody can send tells the panel', async () => {
  const { live, sent, hear } = start()
  const opened = live.openConversation('/')
  hear('conversation', 'assist:new', { code: 'ABC234', key: 'k' })
  await opened
  const heard = []
  live.onThread((type, payload) => heard.push([type, payload.message]))
  live.wait()
  assert.ok('session' in sent.at(-1).payload)
  const message = 'No operator session is open for this visit.'
  hear('error', 'assist:ABC234', { message })
  assert.deepEqual(heard, [['refused', message]])
  assert.equal(live.thread.code, 'ABC234')
})
