// The cart, backed by Drupal Commerce over commerce_api.
//
// Drupal owns the order. This store holds no independent state beyond what the
// last response said, so there is no cache to fall out of step. Every mutation
// posts to Drupal and then re-reads the cart, because Commerce recalculates
// totals, tax and promotions server-side and a locally computed total would be
// a guess.
//
// Calls go through the Druxt client, `this.$druxt`. The order and its items
// are core JSON:API resources, so the client reads them by type.
// commerce_api's cart and checkout routes are not, so those go through the
// client's axios instance. Either way the demo layer's request log sees them
// like every other request.
//
// The cart belongs to a token this browser makes and keeps until the order is
// placed, sent as commerce_api's `Commerce-Cart-Token` header. A cookie would
// do for the cart alone, but the token is also what the browser shows the live
// hub to prove an order is its own, and a cookie cannot be read for that.

const JSON_API = 'application/vnd.api+json'
const TOKEN_KEY = 'commerceCartToken'
const TOKEN_HEADER = 'Commerce-Cart-Token'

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

// The token rides on the client's headers, so every request it makes carries
// it. A shared room swaps the token under the store, so each action checks
// the client still holds this tab's before it asks Drupal anything.
const carryToken = (druxt) => {
  const token = cartToken()
  const { common } = druxt.axios.defaults.headers
  // With no storage there is no token of this tab's own, and the cookie
  // carries the cart: a room's token must not stay behind.
  if (!token) delete common[TOKEN_HEADER]
  else if (common[TOKEN_HEADER] !== token) druxt.addHeaders({ [TOKEN_HEADER]: token })
}

// commerce_api's cart and checkout routes are custom JSON:API resources. They
// are not in the index, so no client method can address them by type, and
// the client has no DELETE. They take the client's axios instance instead,
// and a failure goes through the client's own error handling.
const commerce = async (druxt, method, path, data, token) => {
  const url = `${druxt.options.endpoint}${path}`
  try {
    const res = await druxt.axios.request({
      method,
      url,
      data: data && { data },
      headers: { 'Content-Type': JSON_API, ...(token && { [TOKEN_HEADER]: token }) },
    })
    return res.data
  } catch (error) {
    druxt.error(error, { url })
  }
}

// The client's errors lead with the status and URL, for a log. A shopper is
// shown the JSON:API error Drupal gave, from the response the error keeps.
const reason = (error) => {
  const res = error.response
  const first = ((((res || {}).data || {}).errors) || [])[0] || {}
  return first.detail || first.title || (res ? `${res.status} ${res.statusText}` : error.message)
}

// For the actions that throw to a caller, which shows the message. An error
// with JSON:API errors in it is Drupal's own answer: the request reached it
// and was refused.
const withReason = async (request) => {
  try {
    return await request()
  } catch (error) {
    const thrown = new Error(reason(error))
    thrown.drupal = !!((((error.response || {}).data || {}).errors) || []).length
    thrown.status = (error.response || {}).status
    throw thrown
  }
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
  // cart per store; this demo has one store, so the first is the cart. Only
  // its id is needed from commerce_api. The client then reads the order and
  // its items by type. It asks Drupal itself rather than going through the
  // Druxt store, since each action changes the cart and a stored copy would
  // be stale.
  async load({ commit }) {
    // Only the latest read counts: an older one may be of a room since left.
    const read = (this.cartReads = (this.cartReads || 0) + 1)
    try {
      carryToken(this.$druxt)
      const { data: carts } = await this.$druxt.get(`${this.$druxt.options.endpoint}/carts`, {
        params: { 'fields[order--default]': 'state' },
      })
      if (read !== this.cartReads) return
      const cart = (carts.data || [])[0]
      if (!cart) return commit('setCart', { order: undefined, lines: [] })

      const body = await this.$druxt.getResource(cart.type, cart.id, { include: 'order_items' })
      if (read !== this.cartReads) return
      const order = body.data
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
      if (read === this.cartReads) commit('setError', reason(error))
    }
  },

  // Drupal took a change to the cart: `{ verb, title }`. It does nothing here.
  // The live layer watches for it and tells the room.
  changed() {},

  // `title` names what was added where Drupal's answer does not.
  async add({ commit, dispatch, rootState }, { type, id, quantity = 1, title }) {
    commit('setBusy', true)
    commit('setError', undefined)
    try {
      // A new cart never starts on the token of one that was shared and bought.
      await dispatch('settle')
      const put = async () => {
        carryToken(this.$druxt)
        const body = await commerce(this.$druxt, 'post', '/cart/add', [{ type, id, meta: { quantity } }])
        return ((body || {}).data || [])[0] || {}
      }
      const token = cartToken()
      let line = await put()
      const stray = strayCart(line, token)
      if (stray) {
        // Taken out again, and put in a cart that no guest has the token of.
        await commerce(this.$druxt, 'delete', `/carts/${stray.id}/items`, [{ type: line.type, id: line.id }], token)
        if (cartToken() === token) retireToken(stray.order)
        line = await put()
      }
      // The line's own title, which is how the cart lists it.
      dispatch('changed', { verb: 'added', title: (line.attributes || {}).title || title || 'an item' })
      await dispatch('load')
      // The cart shows itself with the new line, unless the assist panel is
      // open: the drawer would cover it, and the button there says Added.
      if (!rootState.assist.open) commit('setDrawer', true)
    } catch (error) {
      commit('setError', reason(error))
    } finally {
      commit('setBusy', false)
    }
  },

  async remove({ state, commit, dispatch }, line) {
    commit('setBusy', true)
    commit('setError', undefined)
    try {
      carryToken(this.$druxt)
      await commerce(this.$druxt, 'delete', `/carts/${state.order.id}/items`, [{ type: line.type, id: line.id }])
      dispatch('changed', { verb: 'removed', title: line.title || '' })
      await dispatch('load')
    } catch (error) {
      commit('setError', reason(error))
    } finally {
      commit('setBusy', false)
    }
  },

  // Checkout writes go to commerce_api's checkout resource on the cart's
  // order: contact and billing first, then the payment instrument, then the
  // payment itself, which places the order. Each returns Drupal's document.
  async checkout({ state }, attributes) {
    carryToken(this.$druxt)
    const { id } = state.order
    return withReason(() =>
      commerce(this.$druxt, 'patch', `/checkout/${id}`, { type: 'order--default', id, attributes })
    )
  },

  async pay({ state, dispatch }) {
    const { id } = state.order
    carryToken(this.$druxt)
    const body = await withReason(() =>
      commerce(this.$druxt, 'post', `/checkout/${id}/payment`, {
        type: 'payment--payment-default',
        attributes: { capture: true },
      })
    )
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
    return withReason(() => commerce(this.$druxt, 'get', `/checkout/${id}`, undefined, orderToken(id)))
  },

  // The shipping rates Commerce offers this order, once it has an address.
  async shippingRates({ state }) {
    carryToken(this.$druxt)
    const body = await withReason(() => commerce(this.$druxt, 'get', `/checkout/${state.order.id}/shipping-methods`))
    return (body.data || []).map((rate) => ({
      id: rate.id,
      label: ((rate.attributes || {}).service || {}).label || rate.id,
      description: (rate.attributes || {}).description || '',
      amount: ((rate.attributes || {}).amount || {}).formatted || '',
    }))
  },

  // A line is an order item, which core JSON:API serves, but the client's
  // updateResource saves the item alone and the order keeps its old total.
  // commerce_api's route saves the order too, so Commerce recalculates it.
  async setQuantity({ state, commit, dispatch }, { line, quantity }) {
    if (quantity < 1) return dispatch('remove', line)
    commit('setBusy', true)
    commit('setError', undefined)
    try {
      carryToken(this.$druxt)
      await commerce(this.$druxt, 'patch', `/carts/${state.order.id}/items/${line.id}`, {
        type: line.type,
        id: line.id,
        attributes: { quantity },
      })
      dispatch('changed', { verb: 'changed', title: line.title || '' })
      await dispatch('load')
    } catch (error) {
      commit('setError', reason(error))
    } finally {
      commit('setBusy', false)
    }
  },
}
