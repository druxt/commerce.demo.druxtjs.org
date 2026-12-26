/**
 * The cart, the checkout and the blog's second page, which the mock's Commerce
 * recording leaves out.
 *
 * Each cart belongs to the `Commerce-Cart-Token` it was made with, as in
 * Commerce API, so a browser that holds another's token shops in the same
 * cart. A browser that sends none, as one that keeps no storage, is told apart
 * by a cookie, as it is by Drupal's session. Prices and titles come from the recorded catalogue. The answers have
 * the shape a real Commerce 3.4 gives. They are kept in memory, and go when
 * the mock stops. No tax, promotion or delivery rate is worked out: the
 * recorded store has none for these products.
 *
 * Loaded by `decoupled-drupal-mock serve --extension`: scripts/start.mjs.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const TYPE = 'application/vnd.api+json'
const jsonapi = { version: '1.1', meta: { links: { self: { href: 'https://jsonapi.org/format/1.1/' } } } }
const reply = (status, body) => ({
  status,
  headers: { 'content-type': TYPE, 'cache-control': 'must-revalidate, no-cache, private' },
  body: JSON.stringify({ jsonapi, ...body }),
})
const fail = (status, title, detail) => reply(status, { errors: [{ title, status: String(status), detail }] })
const invalid = (detail) => fail(422, 'Unprocessable Content', detail)
const forbidden = () =>
  fail(403, 'Forbidden', "The following permissions are required: 'view commerce_order' OR 'view default commerce_order'.")

const parsed = (body) => (typeof body === 'string' ? JSON.parse(body || 'null') : body)
const sent = ({ body }) => {
  try {
    return (parsed(body) || {}).data
  } catch (error) {
    return undefined
  }
}

const money = (cents, currency = 'USD') => ({
  number: (cents / 100).toFixed(2),
  currency_code: currency,
  formatted: new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100),
})
const now = (request) => new Date(request.now()).toISOString().replace(/\.\d+Z$/, '+00:00')

/** Every order since the mock started, by id. */
const orders = (state) => {
  if (!state.has('commerce:orders')) state.set('commerce:orders', new Map())
  return state.get('commerce:orders')
}
const COOKIE = 'mock_cart'
const cookieOf = ({ headers }) => (new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(headers.cookie || '') || [])[1]
/** Whose cart a request is about: its token's, its cookie's, or nobody's yet. */
const tokenOf = (request) => {
  const token = request.headers['commerce-cart-token'] || request.headers['Commerce-Cart-Token']
  if (token) return token
  const cookie = cookieOf(request)
  return cookie && `cookie:${cookie}`
}
const cartOf = (request) =>
  [...orders(request.state).values()].find((o) => o.state === 'draft' && o.token === tokenOf(request))
/** The order a path names, for the browser whose cart it is or was. */
const ownOrder = (request) => {
  const order = orders(request.state).get(request.params.order)
  return order && order.token === tokenOf(request) ? order : undefined
}
const totalOf = (order) => order.items.reduce((sum, item) => sum + item.cents * item.quantity, 0)

/** The recorded variation a cart line buys. */
const variationOf = ({ drupal, url }, { type, id }) => {
  const bundle = /^product-variation--([\w-]+)$/.exec(type || '')
  if (!bundle || !/^[\w-]+$/.test(id || '')) return undefined
  const answer = drupal.handle('GET', `${url.origin}/jsonapi/product-variations/${bundle[1]}/${id}`, { accept: TYPE })
  return answer.status === 200 ? parsed(answer.body).data : undefined
}

const itemResource = (order, item) => ({
  type: item.type,
  id: item.id,
  attributes: {
    title: item.title,
    quantity: String(item.quantity),
    unit_price: money(item.cents),
    total_price: money(item.cents * item.quantity),
    locked: false,
  },
  relationships: {
    order_id: { data: { type: 'order--default', id: order.id } },
    purchased_entity: { data: item.variation },
  },
})

const orderResource = (order) => {
  const total = money(totalOf(order))
  const missing = ['billing_information', 'shipping_information'].filter((field) => !order[field])
  return {
    type: 'order--default',
    id: order.id,
    attributes: {
      order_number: order.number,
      email: order.email,
      state: order.state,
      created: order.created,
      changed: order.changed,
      placed: order.placed,
      completed: order.placed,
      total_price: total,
      total_paid: order.placed ? total : null,
      billing_information: order.billing_information,
      shipping_information: order.shipping_information,
      shipping_method: '',
      payment_instrument: order.payment_instrument,
      order_total: { subtotal: total, adjustments: [], total },
      cart: order.state === 'draft',
    },
    relationships: { order_items: { data: order.items.map(({ type, id }) => ({ type, id })) } },
    meta: {
      ...(missing.length && {
        constraints: missing.map((pointer) => ({
          required: { detail: 'This value should not be null.', source: { pointer } },
        })),
      }),
      payment_options: [
        {
          id: 'new--credit_card--example_credit_card',
          label: 'Credit card',
          payment_gateway_id: 'example_credit_card',
          payment_method_id: null,
          payment_method_type_id: 'credit_card',
        },
      ],
    },
  }
}

const readOrder = (request) => {
  const order = ownOrder(request)
  if (!order) return forbidden()
  const included = (request.url.searchParams.get('include') || '').split(',').includes('order_items')
  return reply(200, {
    data: orderResource(order),
    ...(included && { included: order.items.map((item) => itemResource(order, item)) }),
  })
}

const add = (request) => {
  const lines = sent(request)
  if (!Array.isArray(lines) || !lines.length) return invalid('Name what to add.')
  const found = lines.map((line) => ({ line, variation: variationOf(request, line || {}) }))
  const missing = found.find(({ variation }) => !variation)
  if (missing) return invalid(`The entity ${(missing.line || {}).id} does not exist.`)

  let order = cartOf(request)
  let owner
  if (!order) {
    const created = now(request)
    if (!tokenOf(request)) owner = randomUUID()
    order = { id: randomUUID(), token: owner ? `cookie:${owner}` : tokenOf(request), number: null, state: 'draft', email: null, items: [], created, changed: created, placed: null, billing_information: null, shipping_information: null, payment_instrument: null }
    orders(request.state).set(order.id, order)
  }
  const changed = found.map(({ line, variation }) => {
    const quantity = Math.max(1, Number((line.meta || {}).quantity) || 1)
    const { attributes } = variation
    let item = order.items.find((each) => each.variation.id === variation.id)
    if (item) item.quantity += quantity
    else {
      item = {
        id: randomUUID(),
        type: variation.type.endsWith('license-download') ? 'order-item--digital-license-product' : 'order-item--physical-product',
        title: attributes.title,
        quantity,
        cents: Math.round(Number(attributes.price.number) * 100),
        variation: { type: variation.type, id: variation.id },
      }
      order.items.push(item)
    }
    return item
  })
  order.changed = now(request)
  const answered = reply(200, { data: changed.map((item) => itemResource(order, item)) })
  if (owner) answered.headers['set-cookie'] = `${COOKIE}=${owner}; Path=/; HttpOnly; SameSite=Lax`
  return answered
}

const setQuantity = (request) => {
  const order = ownOrder(request)
  const item = order && order.state === 'draft' && order.items.find(({ id }) => id === request.params.item)
  if (!item) return forbidden()
  const quantity = Number(((sent(request) || {}).attributes || {}).quantity)
  if (!(quantity > 0)) return invalid('quantity: This value should be positive.')
  item.quantity = quantity
  order.changed = now(request)
  return reply(200, { data: itemResource(order, item) })
}

const remove = (request) => {
  const order = ownOrder(request)
  if (!order || order.state !== 'draft') return forbidden()
  const ids = [].concat(sent(request) || []).map(({ id }) => id)
  order.items = order.items.filter(({ id }) => !ids.includes(id))
  order.changed = now(request)
  return reply(200, { data: orderResource(order) })
}

const checkout = (request) => {
  const order = ownOrder(request)
  if (!order || order.state !== 'draft') return forbidden()
  const { email, billing_information, shipping_information, payment_instrument } = (sent(request) || {}).attributes || {}
  if (email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return invalid('mail.0.value: This value is not a valid email address.')
  }
  if (email !== undefined) order.email = email
  if (billing_information) order.billing_information = billing_information
  if (shipping_information) order.shipping_information = shipping_information
  if (payment_instrument) {
    // The card is never kept, as the gateway keeps only its last digits.
    const { payment_gateway_id, payment_method_type, payment_details = {} } = payment_instrument
    order.payment_instrument = {
      payment_gateway_id,
      payment_method_type,
      payment_details: { card_type: payment_details.type, card_number: String(payment_details.number || '').slice(-4) },
    }
  }
  order.changed = now(request)
  return reply(200, { data: orderResource(order) })
}

const pay = (request) => {
  const order = ownOrder(request)
  if (!order || order.state !== 'draft' || !order.items.length) return forbidden()
  // Commerce's example gateway declines this billing postcode.
  const declined = ((order.billing_information || {}).address || {}).postal_code === '53140'
  if (!order.payment_instrument || declined) {
    return invalid('We encountered an error processing your payment method. Please verify your details and try again.')
  }
  order.state = 'completed'
  order.placed = order.changed = now(request)
  order.number = String([...orders(request.state).values()].filter(({ placed }) => placed).length)
  return reply(201, {
    data: {
      type: 'payment--payment-default',
      id: randomUUID(),
      attributes: { payment_gateway_mode: 'test', amount: money(totalOf(order)), state: 'completed', completed: order.placed },
      relationships: { order_id: { data: { type: 'order--default', id: order.id } } },
    },
  })
}

// The Druxt logo on the landing page. The overlay holds what JSON:API answers
// and no files, so the picture is the shop's own copy.
const logo = readFileSync(new URL('../static/druxt.svg', import.meta.url), 'utf8')

/** A page of the blog's View. Only its first was recorded; the rest are the other posts. */
const blogPage = ({ drupal, url, headers }, page) => {
  const read = (path) => parsed(drupal.handle('GET', `${url.origin}${path}`, headers).body)
  const path = '/jsonapi/views/blog/blog_page'
  const first = read(path)
  if (!page) return reply(200, first)
  const shown = new Set(first.data.map(({ id }) => id))
  const size = first.data.length
  const older = read('/jsonapi/node/article?sort=-created').data.filter(({ id }) => !shown.has(id))
  const at = (n) => ({ href: `${url.origin}${path}?page=${n}` })
  return reply(200, {
    data: older.slice((page - 1) * size, page * size),
    meta: { count: size + older.length },
    links: { prev: at(page - 1), ...(older.length > page * size && { next: at(page + 1) }), self: at(page) },
  })
}

const answer = (request, next) => {
  const { method, route, query, url, drupal, headers } = request
  if (method !== 'GET') return next()
  // Druxt looks a page up with its query, which Drupal's router leaves out.
  const [path, more] = (query.path || '').split('?')
  if (route === '/router/translate-path' && more !== undefined) {
    const plain = new URL(url)
    plain.searchParams.set('path', path)
    return drupal.handle('GET', plain.href, headers)
  }
  if (route === '/jsonapi/views/blog/blog_page' && /^\d+$/.test(query.page || '')) return blogPage(request, Number(query.page))
  return next()
}

export default {
  name: 'commerce-cart',
  answer,
  routes: {
    'GET /sites/default/files/druxt/druxt-mark.png': () => ({
      status: 200,
      headers: { 'content-type': 'image/svg+xml' },
      body: logo,
    }),
    'GET /jsonapi/carts': (request) => {
      const cart = cartOf(request)
      const included = (request.url.searchParams.get('include') || '').split(',').includes('order_items')
      return reply(200, {
        data: cart ? [orderResource(cart)] : [],
        ...(cart && included && { included: cart.items.map((item) => itemResource(cart, item)) }),
      })
    },
    'POST /jsonapi/cart/add': add,
    'PATCH /jsonapi/carts/:order/items/:item': setQuantity,
    'DELETE /jsonapi/carts/:order/items': remove,
    'GET /jsonapi/orders/default/:order': readOrder,
    'GET /jsonapi/checkout/:order': readOrder,
    'PATCH /jsonapi/checkout/:order': checkout,
    'GET /jsonapi/checkout/:order/shipping-methods': (request) =>
      ownOrder(request) ? reply(200, { data: [] }) : forbidden(),
    'POST /jsonapi/checkout/:order/payment': pay,
  },
}
