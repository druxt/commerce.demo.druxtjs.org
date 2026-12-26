import test from 'node:test'
import assert from 'node:assert/strict'
import { state as initial, mutations, actions } from '../store/assist.js'

// The store as Vuex runs it: commits apply the mutations to one state.
const store = (post) => {
  const state = initial()
  const commit = (type, payload) => mutations[type](state, payload)
  const context = { $axios: { post } }
  return { state, commit, ask: (q) => actions.askConcierge.call(context, { commit, state }, q) }
}

test("the concierge's picks for one thread do not land on the next one selected", async () => {
  let answer
  const s = store(() => new Promise((resolve) => (answer = resolve)))
  s.commit('select', 'AAAAAA')
  const asked = s.ask('a hat')
  s.commit('select', 'BBBBBB')
  answer({ data: { note: 'For A', picks: [{ sku: 'HAT', why: 'warm' }] } })
  await asked
  assert.equal(s.state.picks, null)
  assert.equal(s.state.asking, false)
})

test('the picks land when the thread is still the one selected', async () => {
  const s = store(async () => ({ data: { note: 'For A', picks: [{ sku: 'HAT', why: 'warm' }] } }))
  s.commit('select', 'AAAAAA')
  await s.ask('a hat')
  assert.deepEqual(s.state.picks.picks, [{ sku: 'HAT', why: 'warm', on: true }])
})

test("an older question's answer leaves the newer one asking", async () => {
  const answers = []
  const s = store(() => new Promise((resolve) => answers.push(resolve)))
  s.commit('select', 'AAAAAA')
  const first = s.ask('a hat')
  s.commit('select', 'BBBBBB')
  const second = s.ask('a scarf')
  answers[0]({ data: { note: 'For A', picks: [{ sku: 'HAT', why: 'warm' }] } })
  await first
  assert.equal(s.state.asking, true)
  answers[1]({ data: { note: 'For B', picks: [{ sku: 'SCARF', why: 'long' }] } })
  await second
  assert.equal(s.state.asking, false)
  assert.equal(s.state.picks.note, 'For B')
})

test('a failure on one thread does not show on the next one selected', async () => {
  let fail
  const s = store(() => new Promise((resolve, reject) => (fail = reject)))
  s.commit('select', 'AAAAAA')
  const asked = s.ask('a hat')
  s.commit('select', 'BBBBBB')
  fail(new Error('down'))
  await asked
  assert.equal(s.state.error, '')
  assert.equal(s.state.asking, false)
})

test('a question that works clears the error of the one before', async () => {
  const s = store(async () => ({ data: { note: '', picks: [] } }))
  s.commit('select', 'AAAAAA')
  s.commit('error', 'The concierge did not answer.')
  await s.ask('a hat')
  assert.equal(s.state.error, '')
})

// The console on a socket that only records.
const console_ = ({ connected = true, open = connected } = {}) => {
  const state = initial()
  const commit = (type, payload) => mutations[type](state, payload)
  const handlers = []
  const sent = []
  const left = []
  const $sockets = {
    state: { connected },
    open,
    on: (type, fn) => {
      const entry = { type, fn }
      handlers.push(entry)
      return () => handlers.includes(entry) && handlers.splice(handlers.indexOf(entry), 1)
    },
    join() {},
    leave: (channel) => left.push(channel),
    // As the socket does: a closing one drops what it is given.
    send: (type, channel) => $sockets.open && !!sent.push([type, channel]),
  }
  const app = { $sockets, $auth: { strategy: { token: { get: () => 'Bearer t' } } } }
  const run = (action, payload) => actions[action].call(app, { commit, state }, payload)
  const hear = (type, channel, payload = {}) =>
    handlers.filter((h) => h.type === type).forEach((h) => h.fn({ type, channel, payload }))
  return { state, commit, run, hear, sent, left, handlers, $sockets }
}

test('a claim nobody answers ends, leaves the room and can be tried again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const c = console_()
  const claim = c.run('claim', 'AAAAAA')
  t.mock.timers.tick(10000)
  assert.equal(await claim, false)
  assert.match(c.state.error, /live connection is down/)
  assert.deepEqual(c.left, ['assist:AAAAAA'])
  assert.equal(c.handlers.length, 0)
  const again = c.run('claim', 'AAAAAA')
  c.hear('operator', 'assist:AAAAAA')
  assert.equal(await again, true)
  assert.equal(c.state.error, '')
  c.run('unfollow')
})

test('signing out leaves the list and every claimed thread', async () => {
  const c = console_()
  const claim = c.run('claim', 'AAAAAA')
  c.hear('operator', 'assist:AAAAAA')
  await claim
  c.commit('select', 'AAAAAA')
  c.run('unfollow')
  assert.deepEqual(c.left, ['assist:AAAAAA', 'assist:new'])
  assert.equal(c.state.selected, '')
  assert.deepEqual(c.state.threads, [])
})

test('signing out ends a claim nobody has answered yet, and its answer claims nothing', async () => {
  const c = console_()
  const claim = c.run('claim', 'AAAAAA')
  c.run('unfollow')
  assert.equal(await claim, false)
  assert.deepEqual(c.left, ['assist:AAAAAA', 'assist:new'])
  c.hear('operator', 'assist:AAAAAA')
  c.left.length = 0
  c.run('unfollow')
  assert.deepEqual(c.left, ['assist:new'])
  assert.equal(c.state.error, '')
})

test('signing out during a claim on a closing socket leaves its room when it is back', () => {
  const c = console_({ connected: true, open: false })
  c.run('claim', 'AAAAAA')
  c.run('unfollow')
  c.$sockets.open = true
  c.hear('hello')
  assert.deepEqual(c.sent, [
    ['leave', 'assist:new'],
    ['leave', 'assist:AAAAAA'],
  ])
})

test('a turn a closing socket drops is not called sent', () => {
  const c = console_({ connected: true, open: false })
  assert.equal(c.run('say', { code: 'AAAAAA', text: 'Hi' }), false)
  assert.match(c.state.error, /live connection is down/)
  c.$sockets.open = true
  assert.equal(c.run('say', { code: 'AAAAAA', text: 'Hi' }), true)
  assert.equal(c.state.error, '')
})

test('signing out on a closed socket leaves the rooms when it is back', () => {
  const c = console_({ connected: false })
  c.run('unfollow')
  assert.deepEqual(c.sent, [])
  c.$sockets.open = true
  c.hear('hello')
  assert.deepEqual(c.sent, [['leave', 'assist:new']])
  c.hear('hello')
  assert.equal(c.sent.length, 1)
})

test('a hand back on a closed socket keeps the thread', () => {
  const c = console_({ connected: false })
  c.commit('select', 'AAAAAA')
  c.run('handback', 'AAAAAA')
  assert.equal(c.state.selected, 'AAAAAA')
  assert.match(c.state.error, /live connection is down/)
  c.$sockets.open = true
  c.run('handback', 'AAAAAA')
  assert.equal(c.state.selected, '')
  assert.deepEqual(c.sent, [['handback', 'assist:AAAAAA']])
})

test('signing in again before the socket is back follows the threads after the old rooms are left', () => {
  const c = console_({ connected: false })
  c.run('claim', 'AAAAAA')
  c.run('unfollow')
  c.run('follow', 'SESS22')
  c.$sockets.open = true
  c.hear('hello')
  assert.deepEqual(c.sent, [
    ['leave', 'assist:new'],
    ['join', 'assist:new'],
    ['leave', 'assist:AAAAAA'],
    ['list', 'assist:new'],
  ])
  c.run('unfollow')
})
