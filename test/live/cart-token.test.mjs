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
    get: (url) => $druxt.axios.request({ url, method: 'GET' }),
    axios: {
      defaults: { headers: { common } },
      request: async ({ url, method, headers, validateStatus }) => {
        const token = { ...common, ...headers }['Commerce-Cart-Token']
        sent.push({
          call: `${method.toUpperCase()} ${url.replace('/jsonapi', '').split('?')[0]}`,
          token,
        })
        const response = { data: {}, statusText: '', status: 200, ...(await answer(url, token)) }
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
  return {
    sent,
    errors,
    add: () => context.dispatch('add', { type: 'variation', id: 'v1' }),
    load: () => context.dispatch('load'),
  }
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

test("an item that lands in a new cart on the shared token is moved to one of the owner's own", async () => {
  const shared = store.cartToken()
  store.lendCart('order-1')
  // A guest buys the shared cart after it was read as open and before the item
  // reaches Drupal, which starts another cart on the token it came with.
  const carts = {}
  const { sent, errors, add } = shop((url, token) => {
    if (url.includes('/checkout/')) return orderIn('draft')
    if (!url.endsWith('/cart/add')) return {}
    carts[token] = carts[token] || `new-${Object.keys(carts).length}`
    return {
      data: {
        data: [
          {
            type: 'item',
            id: 'i1',
            attributes: {},
            relationships: { order_id: { data: { id: carts[token] } } },
          },
        ],
      },
    }
  })
  await add()
  const own = store.cartToken()
  assert.notEqual(own, shared)
  assert.deepEqual(errors, [])
  assert.deepEqual(sent.slice(1, 4), [
    { call: 'POST /cart/add', token: shared },
    { call: 'DELETE /carts/new-0/items', token: shared },
    { call: 'POST /cart/add', token: own },
  ])
})

test('an order is still read with its own token when nothing can be stored', () => {
  store.adoptToken('shared')
  globalThis.window.localStorage.setItem = () => {
    throw new Error('full')
  }
  store.retireToken('order-1')
  assert.equal(store.orderToken('order-1'), 'shared')
  assert.notEqual(store.cartToken(), 'shared')
})

test('a cart read before a room was left does not replace the one read after', async () => {
  const answers = []
  const carts = []
  const ask = () => new Promise((resolve) => answers.push(resolve))
  const $druxt = {
    options: { endpoint: '/jsonapi' },
    addHeaders() {},
    get: ask,
    getResource: async (type, id) => ({ data: { type, id, attributes: {} } }),
    axios: { defaults: { headers: { common: {} } }, request: ask },
  }
  const vuex = { $druxt }
  const load = () => store.actions.load.call(vuex, { commit: (type, value) => carts.push(value) })
  const cart = (id) => ({ status: 200, data: { data: [{ id, type: 'order', attributes: {} }] } })
  const shared = load()
  const own = load()
  answers[1](cart('own'))
  await own
  answers[0](cart('shared'))
  await shared
  assert.deepEqual(
    carts.map(({ order }) => order.id),
    ['own']
  )
})

test('a cart read that fails after a newer one began is not shown as an error', async () => {
  const answers = []
  const said = []
  const $druxt = {
    options: { endpoint: '/jsonapi' },
    addHeaders() {},
    axios: {
      defaults: { headers: { common: {} } },
      request: () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
    },
  }
  $druxt.get = (url) => $druxt.axios.request({ url })
  const load = () => store.actions.load.call(vuex, { commit: (type) => said.push(type) })
  const vuex = { $druxt }
  const old = load()
  const latest = load()
  answers[1].resolve({ status: 200, data: { data: [] } })
  await latest
  answers[0].reject(new Error('gone'))
  await old
  assert.deepEqual(said, ['setCart'])
})

for (const who of ['the owner', 'a guest']) {
  test(`an item ${who} was adding when the shared cart was bought ends in a cart of their own`, async () => {
    const shared = 'shared-token'
    store.adoptToken(shared)
    if (who === 'the owner') store.lendCart('order-1')
    let lines = 0
    const { sent, errors, add } = shop((url) => {
      if (url.includes('/checkout/')) return orderIn('draft')
      if (!url.endsWith('/cart/add')) return {}
      // The room hears of the order before the first line is answered.
      if (!lines++) store.retireToken('order-1')
      const order_id = { data: { id: `new-${lines}` } }
      return {
        data: {
          data: [{ type: 'item', id: `i${lines}`, attributes: {}, relationships: { order_id } }],
        },
      }
    })
    await add()
    const own = store.cartToken()
    assert.notEqual(own, shared)
    assert.deepEqual(errors, [])
    assert.deepEqual(
      sent.filter(({ call }) => /add|items/.test(call)),
      [
        { call: 'POST /cart/add', token: shared },
        { call: 'DELETE /carts/new-1/items', token: shared },
        { call: 'POST /cart/add', token: own },
      ]
    )
    assert.equal(store.orderToken('order-1'), shared)
  })
}

test('an item that made it into the order before it was bought stays there', async () => {
  store.adoptToken('shared-2')
  store.lendCart('order-2')
  const { sent, add } = shop((url) => {
    if (url.includes('/checkout/')) return orderIn('draft')
    if (!url.endsWith('/cart/add')) return {}
    store.retireToken('order-2')
    const order_id = { data: { id: 'order-2' } }
    return {
      data: { data: [{ type: 'item', id: 'i1', attributes: {}, relationships: { order_id } }] },
    }
  })
  await add()
  assert.equal(sent.filter(({ call }) => /add|items/.test(call)).length, 1)
})

test("a guest's item answered before the room hears of the checkout ends in their own cart", async () => {
  store.adoptToken('shared-3', 'order-3')
  let lines = 0
  const { sent, errors, add } = shop((url) => {
    if (!url.endsWith('/cart/add')) return {}
    const order_id = { data: { id: `new-${++lines}` } }
    return {
      data: {
        data: [{ type: 'item', id: `i${lines}`, attributes: {}, relationships: { order_id } }],
      },
    }
  })
  await add()
  const own = store.cartToken()
  assert.notEqual(own, 'shared-3')
  assert.deepEqual(errors, [])
  assert.deepEqual(
    sent.filter(({ call }) => /add|items/.test(call)),
    [
      { call: 'POST /cart/add', token: 'shared-3' },
      { call: 'DELETE /carts/new-1/items', token: 'shared-3' },
      { call: 'POST /cart/add', token: own },
    ]
  )
  // The order still opens for the guest when the room does hear of it.
  store.retireToken('order-3')
  assert.equal(store.orderToken('order-3'), 'shared-3')
  assert.equal(store.cartToken(), own)
})

test("a guest's item stays in the shared cart while it is open", async () => {
  store.adoptToken('shared-4', 'order-4')
  const { sent, add } = shop((url) =>
    url.endsWith('/cart/add')
      ? {
          data: {
            data: [
              {
                type: 'item',
                id: 'i1',
                attributes: {},
                relationships: { order_id: { data: { id: 'order-4' } } },
              },
            ],
          },
        }
      : {}
  )
  await add()
  assert.equal(sent.filter(({ call }) => /add|items/.test(call)).length, 1)
  assert.equal(store.cartToken(), 'shared-4')
})

test('a tab with no token of its own sends none, not the one of the room it left', async () => {
  const refuse = () => {
    throw new Error('blocked')
  }
  const blocked = { getItem: refuse, setItem: refuse, removeItem: refuse }
  globalThis.window = { localStorage: blocked, sessionStorage: blocked }
  const { sent, load } = shop(() => ({ data: { data: [] } }))
  store.adoptToken('shared')
  await load()
  store.dropToken()
  await load()
  assert.deepEqual(
    sent.map(({ token }) => token),
    ['shared', undefined]
  )
})
