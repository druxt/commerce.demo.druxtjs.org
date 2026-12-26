import test from 'node:test'
import assert from 'node:assert/strict'
import { state as initial, mutations, actions } from '../store/session.js'

// The session's store on a socket that only records.
const console_ = (open) => {
  const state = { ...initial(), attached: 'SESS22', code: 'SESS22' }
  const commit = (type, payload) => mutations[type](state, payload)
  const sent = []
  let hello = []
  const $sockets = {
    open,
    on: (type, fn) => {
      if (type === 'hello') hello.push(fn)
      return () => (hello = hello.filter((f) => f !== fn))
    },
    join() {},
    leave() {},
    send: (type, channel) => $sockets.open && !!sent.push([type, channel]),
  }
  const app = { $sockets, $auth: { strategy: { token: { get: () => 'Bearer t' } } } }
  const run = (action) => actions[action].call(app, { commit, state })
  return { run, sent, $sockets, back: () => [...hello].forEach((fn) => fn()) }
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
