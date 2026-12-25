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

/** The store's own actions on a Drupal that answers what `answer` says. */
const shop = (answer) => {
  const sent = []
  const common = {}
  const errors = []
  const $druxt = {
    options: { endpoint: '/jsonapi' },
    addHeaders: (headers) => Object.assign(common, headers),
    error: (error) => {
      throw error
    },
    axios: {
      defaults: { headers: { common } },
      request: async ({ url, method, headers, validateStatus }) => {
        const token = { ...common, ...headers }['Commerce-Cart-Token']
        sent.push({
          call: `${method.toUpperCase()} ${url.replace('/jsonapi', '').split('?')[0]}`,
          token,
        })
        const response = { data: {}, statusText: '', status: 200, ...(await answer(url)) }
        if (response.status >= 400 && !validateStatus)
          throw Object.assign(new Error('failed'), { response })
        return response
      },
    },
  }
  const context = {
    state: { lines: [] },
    rootState: { assist: { open: false } },
    commit: (type, value) => type === 'setError' && value && errors.push(value),
    dispatch: async (type, payload) => store.actions[type].call({ $druxt }, context, payload),
  }
  return { sent, errors, add: () => context.dispatch('add', { type: 'variation', id: 'v1' }) }
}
const orderIn = (state) => ({ data: { data: { id: 'order-1', attributes: { state } } } })

test('an item waits for the check on a shared cart, and goes in a new one when that was bought', async () => {
  const shared = store.cartToken()
  store.lendCart('order-1')
  let answered
  const { sent, add } = shop((url) =>
    url.includes('/checkout/') ? new Promise((resolve) => (answered = resolve)) : {}
  )
  const adding = add()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(sent, [{ call: 'GET /checkout/order-1', token: shared }])
  answered(orderIn('fulfillment'))
  await adding
  const added = sent.find(({ call }) => call === 'POST /cart/add')
  assert.equal(added.token, store.cartToken())
  assert.notEqual(added.token, shared)
})

test('nothing is added while a shared cart cannot be checked', async () => {
  const shared = store.cartToken()
  store.lendCart('order-1')
  const { sent, errors, add } = shop(() => ({ status: 503 }))
  await add()
  assert.deepEqual(
    sent.map(({ call }) => call),
    ['GET /checkout/order-1']
  )
  assert.deepEqual(errors, ['Your last cart could not be checked. Try again in a moment.'])
  assert.equal(store.cartToken(), shared)
})

test('a shared cart that is still open is added to, and one Drupal no longer has is not waited for', async () => {
  const shared = store.cartToken()
  store.lendCart('order-1')
  const open = shop((url) => (url.includes('/checkout/') ? orderIn('draft') : {}))
  await open.add()
  assert.equal(open.sent.find(({ call }) => call === 'POST /cart/add').token, shared)
  const gone = shop((url) =>
    url.includes('/checkout/') ? { status: 404, data: { errors: [{ title: 'Not Found' }] } } : {}
  )
  await gone.add()
  assert.notEqual(gone.sent.find(({ call }) => call === 'POST /cart/add').token, shared)
})

test('a guest in another room fills that cart, whatever became of their own', async () => {
  store.lendCart('order-1')
  store.adoptToken('theirs')
  const { sent, add } = shop(() => ({}))
  await add()
  assert.equal(sent[0].call, 'POST /cart/add')
  assert.equal(sent[0].token, 'theirs')
})
