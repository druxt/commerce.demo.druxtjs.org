import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'

const storage = () => {
  const kept = new Map()
  return {
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  }
}

let copies = 0
let store
beforeEach(async () => {
  globalThis.window = { localStorage: storage(), sessionStorage: storage() }
  store = await import(`../../nuxt/store/cart.js?copy=${copies++}`)
})

test('a placed order takes its token with it, and the next cart gets a new one', () => {
  const first = store.cartToken()
  assert.equal(store.cartToken(), first)
  store.retireToken('order-1')
  assert.notEqual(store.cartToken(), first)
  assert.equal(store.orderToken('order-1'), first)
  assert.equal(store.orderToken('order-2'), store.cartToken())
  // Heard again from the room: the order keeps the token it was placed with.
  const second = store.cartToken()
  store.retireToken('order-1')
  assert.equal(store.orderToken('order-1'), first)
  assert.equal(store.cartToken(), second)
})

test('a guest goes back to a cart of its own, and still reads the order', () => {
  const own = store.cartToken()
  store.adoptToken('shared')
  assert.equal(store.cartToken(), 'shared')
  store.retireToken('order-1')
  assert.equal(store.cartToken(), own)
  assert.equal(store.orderToken('order-1'), 'shared')
})

test('a shared token holds for the page when the tab has no storage', () => {
  globalThis.window.sessionStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('full')
    },
    removeItem: () => {},
  }
  const own = store.cartToken()
  store.adoptToken('shared')
  assert.equal(store.cartToken(), 'shared')
  store.dropToken()
  assert.equal(store.cartToken(), own)
})

test('a cart lent to a room is settled once its order is placed', async () => {
  const asked = []
  let state = 'draft'
  const dispatch = async (type, payload) => {
    asked.push(type)
    if (type === 'order') return { data: { id: payload, attributes: { state } } }
    if (type === 'placed') return store.actions.placed({ dispatch }, payload)
  }
  const token = store.cartToken()
  await store.actions.settle({ dispatch })
  assert.deepEqual(asked, [])
  store.lendCart('order-1')
  await store.actions.settle({ dispatch })
  assert.equal(store.cartToken(), token)
  state = 'fulfillment'
  await store.actions.settle({ dispatch })
  assert.notEqual(store.cartToken(), token)
  asked.length = 0
  await store.actions.settle({ dispatch })
  assert.deepEqual(asked, [])
})
