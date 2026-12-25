// The cart, backed by Drupal Commerce over commerce_api.
//
// Drupal owns the order. This store holds no independent state beyond what the
// last response said, so there is no cache to fall out of step. Every mutation
// posts to Drupal and then re-reads the cart, because Commerce recalculates
// totals, tax and promotions server-side and a locally computed total would be
// a guess.
//
// Calls go to `/jsonapi/...` on this origin, which Nuxt proxies to Drupal.
// They go through the Druxt client's axios instance, so the demo layer's
// request log sees them like every other request.
//
// The cart belongs to a token this browser makes and keeps until the order is
// placed, sent as commerce_api's `Commerce-Cart-Token` header. A cookie would do for the cart
// alone, but the token is also what the browser shows the live hub to prove an
// order is its own, and a cookie cannot be read for that.

const API = '/jsonapi'
const JSON_API = 'application/vnd.api+json'
const TOKEN_KEY = 'commerceCartToken'

// randomUUID needs a secure context, and getRandomValues does not.
const randomToken = () =>
  (crypto.randomUUID && crypto.randomUUID()) ||
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

const SHARED_KEY = 'commerceCartShared'
const SHARED_ORDER_KEY = 'commerceCartSharedOrder'
const LENT_KEY = 'commerceCartLent'
const ORDERS_KEY = 'commerceOrderTokens'
const ORDERS_KEPT = 20

const readJson = (key) => {
  try {
    return JSON.parse(window.localStorage.getItem(key)) || null
  } catch (e) {
    return null
  }
}
const writeJson = (key, value) => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch (e) {
    // No storage: nothing outlives the page.
  }
}

// The shared token, and the order its cart is, where the tab has no storage to
// keep them in.
let held = ''
let heldOrder = ''

/** A room's token, held by this tab while it shops with someone. */
const sharedToken = () => {
  try {
    return window.sessionStorage.getItem(SHARED_KEY) || held
  } catch (e) {
    return held
  }
}

/** The order that a room's cart is, as its owner's tab named it. */
const sharedOrder = () => {
  try {
    return window.sessionStorage.getItem(SHARED_ORDER_KEY) || heldOrder
  } catch (e) {
    return heldOrder
  }
}

/** Shop with someone: their cart's token is this tab's until it leaves. */
export const adoptToken = (token, order = '') => {
  held = token
  heldOrder = order
  try {
    window.sessionStorage.setItem(SHARED_KEY, token)
    window.sessionStorage.setItem(SHARED_ORDER_KEY, order)
  } catch (e) {
    // No storage: the shared cart lasts as long as the page.
  }
}

export const dropToken = () => {
  held = ''
  heldOrder = ''
  try {
    window.sessionStorage.removeItem(SHARED_KEY)
    window.sessionStorage.removeItem(SHARED_ORDER_KEY)
  } catch (e) {
    // Nothing held.
  }
}

/** The cart token this tab shops with: a room's while in one, else its own, made on first use. Empty on the server. */
export const cartToken = () => {
  if (typeof window === 'undefined') return ''
  const shared = sharedToken()
  if (shared) return shared
  try {
    let token = window.localStorage.getItem(TOKEN_KEY)
    if (!token) {
      token = randomToken()
      window.localStorage.setItem(TOKEN_KEY, token)
    }
    return token
  } catch (e) {
    // No storage: the session cookie carries the cart instead.
    return ''
  }
}

// The orders placed on this page, for a browser with no room to store them.
const proofs = {}

/** The token that proves an order: the one it was placed with, or the cart's. */
export const orderToken = (id) => {
  if (typeof window === 'undefined') return ''
  return proofs[id] || (readJson(ORDERS_KEY) || {})[id] || cartToken()
}

/** The cart is open to a room. Kept until its order is placed, by anyone. */
export const lendCart = (order) => {
  const token = cartToken()
  if (order && token) writeJson(LENT_KEY, { order, token })
}

/** The order that a token's cart is: lent to a room, joined in one, or bought. */
const orderOf = (token) => {
  const lent = readJson(LENT_KEY) || {}
  if (lent.token === token) return lent.order
  if (sharedToken() === token && sharedOrder()) return sharedOrder()
  const orders = { ...(readJson(ORDERS_KEY) || {}), ...proofs }
  return Object.keys(orders).find((id) => orders[id] === token)
}

/**
 * The cart an added line is in, when that is not the shared one but a new one
 * on the token it was sent with. Drupal starts it if the shared cart was
 * bought first, which this browser may hear of before the line's answer.
 */
const strayCart = (line, token) => {
  const order = token && orderOf(token)
  const { id } = (((line.relationships || {}).order_id || {}).data) || {}
  return id && order && id !== order ? { id, order } : null
}

/**
 * An order is placed, so its token is done with: the next cart gets a new one,
 * and a copy a guest kept opens nothing later. The old one is kept beside the
 * order, which it still reads.
 */
export const retireToken = (order) => {
  const token = orderToken(order)
  if (!order || !token) return
  proofs[order] = token
  const { [order]: _, ...others } = readJson(ORDERS_KEY) || {}
  writeJson(ORDERS_KEY, Object.fromEntries([...Object.entries(others), [order, token]].slice(-ORDERS_KEPT)))
  dropToken()
  try {
    if (window.localStorage.getItem(TOKEN_KEY) === token) window.localStorage.removeItem(TOKEN_KEY)
    if ((readJson(LENT_KEY) || {}).order === order) window.localStorage.removeItem(LENT_KEY)
  } catch (e) {
    // No storage: the cookie carried the cart.
  }
}

// Every response is JSON:API, and its errors are a documented shape. Reading
// them here means callers get a usable message rather than "request failed".
const request = async (axios, url, options = {}) => {
  const token = options.token || cartToken()
  const res = await axios.request({
    url,
    method: options.method || 'GET',
    data: options.body,
    headers: {
      Accept: JSON_API,
      'Content-Type': JSON_API,
      ...(token ? { 'Commerce-Cart-Token': token } : {}),
      ...(options.headers || {}),
    },
    withCredentials: true,
    validateStatus: () => true,
  })
  const body = res.data && typeof res.data === 'object' ? res.data : {}
  if (body.errors) {
    const error = new Error(body.errors[0].detail || body.errors[0].title || 'Request failed')
    // Drupal's own answer: the request reached it and was refused.
    error.drupal = true
    error.status = res.status
    throw error
  }
  if (res.status >= 400) throw Object.assign(new Error(`${res.status} ${res.statusText}`), { status: res.status })
  return body
}

export const state = () => ({
  order: undefined,
  lines: [],
  busy: false,
  error: undefined,
  // The drawer: the cart in the layout, on every route.
  drawer: false,
})

export const getters = {
  count: (state) => state.lines.reduce((n, line) => n + line.quantity, 0),
  total: (state) => ((state.order || {}).total_price || {}).formatted || '',
  subtotal: (state) => ((((state.order || {}).order_total || {}).subtotal) || {}).formatted || '',
  isEmpty: (state) => !state.lines.length,
  orderId: (state) => (state.order || {}).id,
  // A line's product and image, from the catalogue the rest of the store holds.
  productOf: (state, getters, rootState) => (line) =>
    rootState.catalogue.items.find((p) => p.variations.some((v) => v.id === line.variationId)) || null,
  imageOf: (state, getters) => (line) => (getters.productOf(line) || {}).image || '',
  pathOf: (state, getters) => (line) => (getters.productOf(line) || {}).path || '',
  token: () => cartToken(),
  shared: () => typeof window !== 'undefined' && !!sharedToken(),
}

export const mutations = {
  setCart(state, { order, lines }) {
    state.order = order
    state.lines = lines
  },
  setBusy(state, busy) {
    state.busy = busy
  },
  setError(state, error) {
    state.error = error
  },
  setDrawer(state, open) {
    state.drawer = open
  },
}

export const actions = {
  // Read the cart. Commerce returns a collection because a site can have one
  // cart per store; this demo has one store, so the first is the cart.
  async load({ commit }) {
    // Only the latest read counts: an older one may be of a room since left.
    const read = (this.cartReads = (this.cartReads || 0) + 1)
    try {
      const body = await request(this.$druxt.axios, `${API}/carts?include=order_items`)
      if (read !== this.cartReads) return
      const order = (body.data || [])[0]
      if (!order) return commit('setCart', { order: undefined, lines: [] })

      const included = body.included || []
      const refs = ((order.relationships || {}).order_items || {}).data || []
      const lines = refs
        .map((ref) => included.find((r) => r.id === ref.id && r.type === ref.type))
        .filter(Boolean)
        .map((item) => ({
          id: item.id,
          type: item.type,
          title: item.attributes.title,
          quantity: Number(item.attributes.quantity),
          // The variation bought, which the catalogue knows the product and image of.
          variationId: ((((item.relationships || {}).purchased_entity || {}).data) || {}).id || '',
          unitPrice: (item.attributes.unit_price || {}).formatted || '',
          total: (item.attributes.total_price || {}).formatted || '',
        }))

      // Flatten the resource: getters read `total_price` and friends directly,
      // and keeping `attributes` nested made them silently undefined.
      commit('setCart', { order: { id: order.id, type: order.type, ...order.attributes }, lines })
    } catch (error) {
      if (read === this.cartReads) commit('setError', error.message)
    }
  },

  // Drupal took a change to the cart: `{ verb, title }`. It does nothing here.
  // The live layer watches for it and tells the room.
  changed() {},

  // `title` names what was added where Drupal's answer does not.
  async add({ commit, dispatch }, { type, id, quantity = 1, title }) {
    commit('setBusy', true)
    commit('setError', undefined)
    try {
      // A new cart never starts on the token of one that was shared and bought.
      await dispatch('settle')
      const put = async () => {
        const body = await request(this.$druxt.axios, `${API}/cart/add`, {
          method: 'POST',
          body: JSON.stringify({ data: [{ type, id, meta: { quantity } }] }),
        })
        return (body.data || [])[0] || {}
      }
      const token = cartToken()
      let line = await put()
      const stray = strayCart(line, token)
      if (stray) {
        // Taken out again, and put in a cart that no guest has the token of.
        await request(this.$druxt.axios, `${API}/carts/${stray.id}/items`, {
          method: 'DELETE',
          body: JSON.stringify({ data: [{ type: line.type, id: line.id }] }),
          token,
        })
        if (cartToken() === token) retireToken(stray.order)
        line = await put()
      }
      // The line's own title, which is how the cart lists it.
      dispatch('changed', { verb: 'added', title: (line.attributes || {}).title || title || 'an item' })
      await dispatch('load')
      // The cart shows itself with the new line.
      commit('setDrawer', true)
    } catch (error) {
      commit('setError', error.message)
    } finally {
      commit('setBusy', false)
    }
  },

  async remove({ state, commit, dispatch }, line) {
    commit('setBusy', true)
    commit('setError', undefined)
    try {
      await request(this.$druxt.axios, `${API}/carts/${state.order.id}/items`, {
        method: 'DELETE',
        body: JSON.stringify({ data: [{ type: line.type, id: line.id }] }),
      })
      dispatch('changed', { verb: 'removed', title: line.title || '' })
      await dispatch('load')
    } catch (error) {
      commit('setError', error.message)
    } finally {
      commit('setBusy', false)
    }
  },

  // Checkout writes go to commerce_api's checkout resource on the cart's
  // order: contact and billing first, then the payment instrument, then the
  // payment itself, which places the order. Each returns Drupal's document.
  async checkout({ state }, attributes) {
    return request(this.$druxt.axios, `${API}/checkout/${state.order.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data: { type: 'order--default', id: state.order.id, attributes } }),
    })
  },

  async pay({ state, dispatch }) {
    const { id } = state.order
    const body = await request(this.$druxt.axios, `${API}/checkout/${id}/payment`, {
      method: 'POST',
      body: JSON.stringify({ data: { type: 'payment--payment-default', attributes: { capture: true } } }),
    })
    await dispatch('placed', id)
    return body
  },

  // The order is no longer a cart, so its token is retired and the next read
  // gives an empty one.
  async placed({ dispatch }, id) {
    retireToken(id)
    await dispatch('load')
  },

  // A cart this browser opened to a room may have been bought while no page
  // of it was open. Its token is retired before the next cart is filled.
  async settle({ dispatch }) {
    const { order: id, token } = readJson(LENT_KEY) || {}
    // In someone else's room, theirs is the cart being filled.
    if (!id || (sharedToken() && sharedToken() !== token)) return
    let done
    try {
      const { data } = await dispatch('order', id)
      done = data.attributes.state !== 'draft'
    } catch (error) {
      // A cart that Drupal no longer has is done with too. Anything else is not
      // an answer, and a guest may still hold the token.
      done = [403, 404].includes(error.status)
      if (!done) throw new Error('Your last cart could not be checked. Try again in a moment.')
    }
    if (done) await dispatch('placed', id)
  },

  // A placed order, by id, readable with the token it was placed with.
  async order(context, id) {
    return request(this.$druxt.axios, `${API}/checkout/${id}`, { token: orderToken(id) })
  },

  // The shipping rates Commerce offers this order, once it has an address.
  async shippingRates({ state }) {
    const body = await request(this.$druxt.axios, `${API}/checkout/${state.order.id}/shipping-methods`)
    return (body.data || []).map((rate) => ({
      id: rate.id,
      label: ((rate.attributes || {}).service || {}).label || rate.id,
      description: (rate.attributes || {}).description || '',
      amount: ((rate.attributes || {}).amount || {}).formatted || '',
    }))
  },

  async setQuantity({ state, commit, dispatch }, { line, quantity }) {
    if (quantity < 1) return dispatch('remove', line)
    commit('setBusy', true)
    commit('setError', undefined)
    try {
      await request(this.$druxt.axios, `${API}/carts/${state.order.id}/items/${line.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ data: { type: line.type, id: line.id, attributes: { quantity } } }),
      })
      dispatch('changed', { verb: 'changed', title: line.title || '' })
      await dispatch('load')
    } catch (error) {
      commit('setError', error.message)
    } finally {
      commit('setBusy', false)
    }
  },
}
