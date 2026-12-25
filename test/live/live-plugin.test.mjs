import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// The plugin's own imports, as Nuxt resolves them.
const VUE = 'data:text/javascript,export default { observable: (value) => value }'
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'vue') return { url: VUE, shortCircuit: true }
    if (specifier === '~/store/cart')
      return next(new URL('../../nuxt/store/cart.js', import.meta.url).href, context)
    return next(specifier, context)
  },
})
const { default: plugin } = await import('../../nuxt/plugins/live.client.js')

/** The plugin on a socket that only records, and a store that only records. */
const start = () => {
  const handlers = []
  const loads = []
  const $sockets = {
    state: { id: 'me', connected: true },
    on: (type, fn) => {
      const entry = { type, fn }
      handlers.push(entry)
      return () => handlers.splice(handlers.indexOf(entry), 1)
    },
    join() {},
    leave() {},
    send() {},
  }
  const store = {
    dispatch: async (action) => action === 'cart/load' && loads.push(action),
    subscribeAction() {},
    getters: {},
  }
  let live
  globalThis.window = {}
  plugin({ $sockets, store, app: {}, route: {} }, (name, value) => (live = value))
  const hear = (type, channel, payload = {}) =>
    [...handlers]
      .filter((entry) => entry.type === type)
      .forEach((entry) => entry.fn({ type, channel, payload }))
  return { live, loads, hear }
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
