import test from 'node:test'
import assert from 'node:assert/strict'
import { ordersHandler } from '../../nuxt/server/live/orders.js'
import { sessionHandler } from '../../nuxt/server/live/sessions.js'
import { fakeHub, client, errorsTo } from './fake-hub.mjs'

const operatorToken = 'op-token-1234567890abcdef'
const accountOf = async (url, bearer) =>
  bearer === operatorToken
    ? { sub: '2', name: 'operator', roles: ['operator'] }
    : bearer === 'ed-token-1234567890abcdef'
      ? { sub: '3', name: 'editor', roles: [] }
      : null
const orderForToken = async (url, uuid, token) =>
  token === 'cart-1'
    ? { id: uuid, number: '9', state: 'fulfillment', total: '$10.00', email: 'v@example.com' }
    : null
const UUID = '0f1a1b1c-0000-4000-8000-000000000001'

const setup = (drupalGet, who = accountOf) => {
  const hub = fakeHub()
  const drupal = {
    post: async () => ({}),
    patch: async () => ({}),
    get: drupalGet || (async () => ({ data: [] })),
  }
  const session = sessionHandler({
    drupal,
    drupalUrl: 'http://drupal',
    accountOf,
    orderForToken,
    rand: () => 0.1,
  })
  const { orders, order, onTags } = ordersHandler({
    registry: session.registry,
    drupal,
    drupalUrl: 'http://drupal',
    accountOf: who,
    orderForToken,
  })
  return { hub, session, orders, order, onTags }
}

const openSession = async ({ hub, session }) => {
  const op = client('op')
  await hub.enter(session, 'session:new', op)
  await session.message(hub, 'session:new', op, 'open', { token: operatorToken })
  return { op, code: hub.sent.find((m) => m.type === 'session').payload.code }
}

test('a console claims a session with an operator token and gets its orders', async () => {
  const s = setup()
  const { hub, session, orders } = s
  const { op, code } = await openSession(s)
  const visitor = client('v')
  await hub.enter(session, `session:${code}`, visitor)
  await session.message(hub, `session:${code}`, visitor, 'placed', { uuid: UUID, token: 'cart-1' })
  const console2 = client('c2')
  await hub.enter(orders, `orders:${code}`, console2)
  await orders.message(hub, `orders:${code}`, console2, 'claim', { token: operatorToken })
  const list = hub.sent.find((m) => m.to === 'c2' && m.type === 'orders')
  assert.deepEqual(list.payload.orders, [
    { uuid: UUID, number: '9', state: 'fulfillment', total: '$10.00', email: 'v@example.com' },
  ])
  // An editor, a stranger, and a dead code are refused.
  const editor = client('e')
  await hub.enter(orders, `orders:${code}`, editor)
  await orders.message(hub, `orders:${code}`, editor, 'claim', {
    token: 'ed-token-1234567890abcdef',
  })
  await orders.message(hub, `orders:${code}`, client('x'), 'claim', { token: 'nope' })
  await orders.message(hub, 'orders:ZZZZZZ', op, 'claim', { token: operatorToken })
  assert.equal(errorsTo(hub, 'e').length, 1)
  assert.equal(errorsTo(hub, 'x').length, 1)
  assert.equal(errorsTo(hub, 'op').length, 1)
})

test('a console that leaves a session hears no more of it until it claims it again', async () => {
  let answer
  const slow = async (url, bearer) => {
    if (bearer === 'slow') await new Promise((resolve) => (answer = resolve))
    return accountOf(url, bearer === 'slow' ? operatorToken : bearer)
  }
  const s = setup(undefined, slow)
  const { hub, session, orders } = s
  const { op, code } = await openSession(s)
  const channel = `orders:${code}`
  await hub.enter(orders, channel, op)
  await orders.message(hub, channel, op, 'claim', { token: operatorToken })
  assert.ok(session.registry.get(code).consoles.has('op'))
  await hub.exit(orders, channel, op)
  await hub.enter(orders, channel, op)
  hub.sent.length = 0
  const visitor = client('v')
  await hub.enter(session, `session:${code}`, visitor)
  await session.message(hub, `session:${code}`, visitor, 'placed', { uuid: UUID, token: 'cart-1' })
  await orders.message(hub, channel, op, 'end', {})
  assert.ok(session.registry.get(code))
  assert.deepEqual(
    hub.sent.filter((m) => m.to === 'op'),
    []
  )
  // Gone again before Drupal says who it is, the claim is over too.
  const claim = orders.message(hub, channel, op, 'claim', { token: 'slow' })
  while (!answer) await new Promise((resolve) => setImmediate(resolve))
  await hub.exit(orders, channel, op)
  await hub.enter(orders, channel, op)
  answer()
  await claim
  assert.deepEqual(
    hub.sent.filter((m) => m.to === 'op'),
    []
  )
  await orders.message(hub, channel, op, 'claim', { token: operatorToken })
  assert.equal(hub.sent.filter((m) => m.to === 'op' && m.type === 'orders').length, 1)
})

test('a claim brings the count of visitors who came before it', async () => {
  const s = setup()
  const { hub, session, orders } = s
  const { op, code } = await openSession(s)
  await hub.enter(session, `session:${code}`, client('v'))
  await hub.enter(orders, `orders:${code}`, op)
  await orders.message(hub, `orders:${code}`, op, 'claim', { token: operatorToken })
  const counts = hub.sent.filter((m) => m.to === 'op' && m.type === 'counts')
  assert.deepEqual(
    counts.map((m) => m.payload.visitors),
    [1]
  )
})

test('an order room needs the cart token, and the claim brings the state', async () => {
  const { hub, order } = setup()
  const owner = client('v')
  await hub.enter(order, `order:${UUID}`, owner)
  await order.message(hub, `order:${UUID}`, owner, 'claim', { token: 'cart-1' })
  const state = hub.sent.find((m) => m.to === 'v' && m.type === 'order:state')
  assert.equal(state.payload.state, 'fulfillment')
  const thief = client('t')
  await hub.enter(order, `order:${UUID}`, thief)
  await order.message(hub, `order:${UUID}`, thief, 'claim', { token: 'thief' })
  await order.message(hub, 'order:not-a-uuid', client('n'), 'claim', { token: 'cart-1' })
  assert.equal(errorsTo(hub, 't').length, 1)
  assert.equal(errorsTo(hub, 'n').length, 1)
})

test('a purged order tag reaches the proven room and the session consoles, and nobody else', async () => {
  // Drupal's order names the session by its code, which exists once opened.
  const known = { code: '' }
  const get = async (path) =>
    path.includes('order_id%5D=12') || path.includes('order_id]=12')
      ? {
          data: [
            {
              id: UUID,
              attributes: {
                order_number: '12',
                state: 'completed',
                field_demo_session: known.code,
              },
            },
          ],
        }
      : { data: [] }
  const s = setup(get)
  const { hub, orders, order, onTags } = s
  const { op, code } = await openSession(s)
  known.code = code
  const owner = client('v')
  await hub.enter(order, `order:${UUID}`, owner)
  await order.message(hub, `order:${UUID}`, owner, 'claim', { token: 'cart-1' })
  const lurker = client('l')
  await hub.enter(order, `order:${UUID}`, lurker)
  await hub.enter(orders, `orders:${code}`, op)
  await orders.message(hub, `orders:${code}`, op, 'claim', { token: operatorToken })
  hub.sent.length = 0
  s.session.registry.remember(UUID, { number: '12', state: 'fulfillment' }, code)
  await onTags(['node:1', 'commerce_order:12', 'commerce_order:12'])
  const states = hub.sent.filter((m) => m.type === 'order:state')
  assert.deepEqual(states.map((m) => m.to).sort(), ['op', 'v'])
  assert.ok(states.every((m) => m.payload.state === 'completed'))
  assert.equal(s.session.registry.get(code).orders.get(UUID).state, 'completed')
  // Leaving the room forgets the proof.
  await hub.exit(order, `order:${UUID}`, owner)
  hub.sent.length = 0
  await onTags(['commerce_order:12'])
  assert.deepEqual(
    hub.sent.filter((m) => m.type === 'order:state').map((m) => m.to),
    ['op']
  )
})

test('onTags with no order tags, or before any hub, does nothing', async () => {
  const { onTags, hub } = setup()
  await onTags(['node:1'])
  await onTags(['commerce_order:1'])
  assert.equal(hub.sent.length, 0)
})

test('a console ends its session, and the placed payload carries the total', async () => {
  const s = setup()
  const { hub, session, orders } = s
  const { op, code } = await openSession(s)
  await hub.enter(orders, `orders:${code}`, op)
  await orders.message(hub, `orders:${code}`, op, 'claim', { token: operatorToken })
  const visitor = client('v')
  await hub.enter(session, `session:${code}`, visitor)
  await session.message(hub, `session:${code}`, visitor, 'placed', { uuid: UUID, token: 'cart-1' })
  const placed = hub.sent.find((m) => m.type === 'order:placed')
  assert.deepEqual(placed.payload, {
    uuid: UUID,
    number: '9',
    state: 'fulfillment',
    total: '$10.00',
    email: 'v@example.com',
  })
  // A stranger cannot end it; the console can.
  await orders.message(hub, `orders:${code}`, client('x'), 'end', {})
  assert.ok(s.session.registry.get(code))
  await orders.message(hub, `orders:${code}`, op, 'end', {})
  assert.equal(s.session.registry.get(code), undefined)
  assert.ok(hub.sent.some((m) => m.to === 'op' && m.type === 'ended'))
})

test('a shipment purge reaches the order room with the shipment state', async () => {
  const orderDoc = (shipment) => ({
    data: [
      {
        id: UUID,
        attributes: { order_number: '12', state: 'fulfillment', field_demo_session: '' },
        relationships: { shipments: { data: [{ type: 'shipment--default', id: 'ship-1' }] } },
      },
    ],
    included: [{ type: 'shipment--default', id: 'ship-1', attributes: { state: shipment } }],
  })
  let shipped = 'ready'
  const get = async (path) => {
    if (path.startsWith('/jsonapi/shipments/default?'))
      return {
        data: [
          {
            id: 'ship-1',
            relationships: { order_id: { data: { type: 'order--default', id: UUID } } },
          },
        ],
      }
    if (path.startsWith(`/jsonapi/orders/default/${UUID}`)) {
      const doc = orderDoc(shipped)
      return { data: doc.data[0], included: doc.included }
    }
    return orderDoc(shipped)
  }
  const { hub, order, onTags } = setup(get)
  const owner = client('v')
  await hub.enter(order, `order:${UUID}`, owner)
  await order.message(hub, `order:${UUID}`, owner, 'claim', { token: 'cart-1' })
  assert.equal(
    hub.sent.find((m) => m.to === 'v' && m.type === 'order:state').payload.shipment,
    'ready'
  )
  hub.sent.length = 0
  shipped = 'shipped'
  await onTags(['commerce_shipment:1'])
  const moved = hub.sent.find((m) => m.to === 'v' && m.type === 'order:state')
  assert.equal(moved.payload.shipment, 'shipped')
  assert.equal(moved.payload.state, 'fulfillment')
})

test('a purge of many orders and shipments reads every one of them', async () => {
  const read = []
  const { hub, order, onTags } = setup(async (path) => {
    read.push(path)
    return { data: [] }
  })
  await hub.enter(order, `order:${UUID}`, client('v'))
  const ids = Array.from({ length: 25 }, (_, i) => i + 1)
  await onTags([
    ...ids.map((i) => `commerce_order:${i}`),
    ...ids.map((i) => `commerce_shipment:${i}`),
  ])
  assert.equal(read.filter((p) => p.includes('/orders/')).length, 25)
  assert.equal(read.filter((p) => p.includes('/shipments/')).length, 25)
})

const orderBody = (state, shipment) => ({
  data: {
    id: UUID,
    attributes: { order_number: '9', state },
    relationships: { shipments: { data: shipment ? [{ id: 's1' }] : [] } },
  },
  included: shipment ? [{ id: 's1', attributes: { state: shipment } }] : [],
})

test('a claim says no shipment only when Drupal answered, and leaves it out otherwise', async () => {
  let answer = async () => orderBody('fulfillment')
  const { hub, order } = setup((path) => answer(path))
  const v = client('v')
  await hub.enter(order, `order:${UUID}`, v)
  await order.message(hub, `order:${UUID}`, v, 'claim', { token: 'cart-1' })
  assert.equal(hub.sent.pop().payload.shipment, null)
  answer = async () => {
    throw new Error('down')
  }
  await order.message(hub, `order:${UUID}`, v, 'claim', { token: 'cart-1' })
  const { payload } = hub.sent.pop()
  assert.equal(payload.state, 'fulfillment')
  assert.ok(!('shipment' in payload))
})

test('a change told while a claim is read is not followed by the older state', async () => {
  let finish
  const { hub, order, onTags } = setup((path) =>
    path.includes('filter')
      ? Promise.resolve({
          ...orderBody('completed', 'shipped'),
          data: [orderBody('completed', 'shipped').data],
        })
      : new Promise((resolve) => (finish = resolve))
  )
  const v = client('v')
  await hub.enter(order, `order:${UUID}`, v)
  const claim = order.message(hub, `order:${UUID}`, v, 'claim', { token: 'cart-1' })
  while (!finish) await new Promise((resolve) => setImmediate(resolve))
  await onTags(['commerce_order:9'])
  finish(orderBody('fulfillment'))
  await claim
  const states = hub.sent.filter((m) => m.type === 'order:state').map((m) => m.payload.state)
  assert.deepEqual(states, ['completed'])
})

test("a slow read after one purge is not told after the next purge's newer state", async () => {
  const waiting = []
  let answer = async () => orderBody('fulfillment')
  const { hub, order, onTags } = setup((path) => answer(path))
  const v = client('v')
  await hub.enter(order, `order:${UUID}`, v)
  await order.message(hub, `order:${UUID}`, v, 'claim', { token: 'cart-1' })
  hub.sent.length = 0
  answer = () => new Promise((resolve) => waiting.push(resolve))
  const listed = (shipment) => {
    const body = orderBody('fulfillment', shipment)
    return { ...body, data: [body.data] }
  }
  const settled = () => new Promise((resolve) => setImmediate(resolve))
  const purges = [onTags(['commerce_order:9']), onTags(['commerce_order:9'])]
  await settled()
  // Answered last first where both are out, so an overlap would show.
  const states = ['ready', 'shipped']
  for (let n = waiting.length - 1; n >= 0; n--) waiting[n](listed(states[n]))
  await settled()
  if (waiting.length > 1 && purges.length) waiting[1](listed('shipped'))
  await Promise.all(purges)
  const told = hub.sent.filter((m) => m.type === 'order:state').map((m) => m.payload.shipment)
  assert.deepEqual(told, ['ready', 'shipped'])
})
