import test from 'node:test'
import assert from 'node:assert/strict'
import { state as initial, mutations, actions } from '../store/session.js'

// The session's store on a socket that only records.
const console_ = (open, loggedIn = true) => {
  const state = { ...initial(), attached: 'SESS22', code: 'SESS22' }
  const commit = (type, payload) => mutations[type](state, payload)
  const sent = []
  const handlers = {}
  const $sockets = {
    open,
    on: (type, fn) => {
      handlers[type] = [...(handlers[type] || []), fn]
      return () => (handlers[type] = handlers[type].filter((f) => f !== fn))
    },
    join() {},
    leave() {},
    send: (type, channel) => $sockets.open && !!sent.push([type, channel]),
  }
  const app = { $sockets, $auth: { loggedIn, strategy: { token: { get: () => 'Bearer t' } } } }
  const run = (action) =>
    actions[action].call(app, { commit, state, dispatch: async (name) => run(name) })
  const hear = (type, channel, payload = {}) =>
    (handlers[type] || []).forEach((fn) => fn({ type, channel, payload }))
  return { run, sent, state, $sockets, hear, back: () => hear('hello') }
}

test('signing out on a closed socket leaves the orders when it is back', () => {
  const c = console_(false)
  c.run('detach')
  c.$sockets.open = true
  c.back()
  assert.deepEqual(c.sent, [['leave', 'orders:SESS22']])
  c.back()
  assert.equal(c.sent.length, 1)
})

test('signing in again before the socket is back claims the orders after the old room is left', () => {
  const c = console_(false)
  c.run('detach')
  c.run('attach')
  c.$sockets.open = true
  c.back()
  assert.deepEqual(c.sent, [
    ['leave', 'orders:SESS22'],
    ['join', 'orders:SESS22'],
    ['claim', 'orders:SESS22'],
  ])
})

test('a sign-out the socket took is sent again when the socket is next back', () => {
  const c = console_(true)
  c.run('detach')
  c.back()
  c.back()
  assert.deepEqual(c.sent, [
    ['leave', 'orders:SESS22'],
    ['leave', 'orders:SESS22'],
  ])
})

test('a session that opens after the operator signed out is not attached', async () => {
  const c = console_(true, false)
  c.state.attached = ''
  const opening = c.run('open')
  c.hear('session', 'session:new', { code: 'SESS33' })
  await opening
  assert.equal(c.state.code, 'SESS33')
  assert.equal(c.state.attached, '')
})

test('ending a session claims it first', async () => {
  const c = console_(true)
  const ending = c.run('end')
  assert.deepEqual(c.sent, [['claim', 'orders:SESS22']])
  c.hear('orders', 'orders:SESS22', { orders: [] })
  assert.deepEqual(c.sent[1], ['end', 'orders:SESS22'])
  c.hear('ended', 'orders:SESS22')
  await ending
  assert.equal(c.state.code, '')
})

test('a claim the hub refuses keeps the session and says why', async () => {
  const c = console_(true)
  const ending = c.run('end')
  c.hear('error', 'orders:SESS22', { message: 'Only an operator can watch a session.' })
  await assert.rejects(ending, /Only an operator/)
  assert.equal(c.state.code, 'SESS22')
})
