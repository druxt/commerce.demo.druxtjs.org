import test from 'node:test'
import assert from 'node:assert/strict'

let copies = 0
const settle = () => new Promise((resolve) => setImmediate(resolve))
const deferred = () => {
  let resolve
  const promise = new Promise((r) => (resolve = r))
  return { promise, resolve }
}

// The panel's store as Vuex runs it, on a hub that opens when it is told to.
// A fresh copy each time: it keeps the conversation being opened in the module.
const panel = async () => {
  const store = await import(`../../nuxt/store/assist.js?copy=${copies++}`)
  const state = store.state()
  const opening = []
  const posts = []
  const listeners = []
  const turns = []
  const refs = []
  const live = {
    session: 'SESS22',
    // What the socket says of a message: it went out, or was dropped.
    up: true,
    thread: { code: '' },
    onThread: (fn) => {
      listeners.push(fn)
      return () => listeners.splice(listeners.indexOf(fn), 1)
    },
    openConversation: () => {
      const wait = deferred()
      opening.push(wait)
      return wait.promise
    },
    resetConversation: () => (live.thread.code = ''),
    turn: (author, text, picks, extra) => {
      if (!live.up) return false
      turns.push([author, text])
      refs.push(extra.ref)
      return true
    },
    wait: () => live.up && !!turns.push(['wait']),
    cancelWait: () => live.up && !!turns.push(['cancel']),
  }
  const app = {
    $live: live,
    $router: { currentRoute: { fullPath: '/' } },
    $druxt: {
      axios: {
        post: (path, body) => {
          const wait = deferred()
          posts.push({
            body,
            answer: (note) => wait.resolve({ data: { note, picks: [], source: 'model' } }),
          })
          return wait.promise
        },
      },
    },
  }
  const commit = (type, payload) => store.mutations[type](state, payload)
  const getters = {
    get withOperator() {
      return store.getters.withOperator(state)
    },
    get paused() {
      return store.getters.paused(state)
    },
  }
  const dispatch = async (type, payload) =>
    store.actions[type].call(app, { state, commit, dispatch, getters, rootState }, payload)
  const rootState = { cart: { lines: [] }, catalogue: { items: [] } }
  // The hub gives the code, then replays the thread.
  const given = async (n = opening.length - 1, code = `CODE${n}`) => {
    live.thread.code = code
    opening[n].resolve(code)
    await settle()
  }
  const hears = async (type, payload) => {
    for (const fn of [...listeners]) fn(type, payload)
    await settle()
  }
  const opened = async (n, code) => {
    await given(n, code)
    await hears('thread', { turns: [], state: 'concierge' })
  }
  const said = () =>
    state.messages
      .filter((m) => m.role !== 'sys')
      .map((m) => m.text)
      .slice(1)
  return { state, commit, dispatch, live, opening, given, hears, opened, posts, turns, refs, said }
}

test('a question asked while the conversation opens goes on the thread, after the replay', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  const asked = p.dispatch('ask', 'A gift')
  await settle()
  assert.equal(p.state.pending, true)
  assert.equal(p.posts.length, 0)
  await p.opened()
  await open
  await settle()
  assert.deepEqual(p.said(), ['A gift'])
  assert.deepEqual(p.turns, [['visitor', 'A gift']])
  p.posts[0].answer('A candle.')
  await asked
  assert.deepEqual(p.said(), ['A gift', 'A candle.'])
  assert.equal(p.state.pending, false)
})

test('the wait for the replay starts when the conversation is open, however long that took', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  const asked = p.dispatch('ask', 'A gift')
  t.mock.timers.tick(9000)
  await p.given()
  assert.deepEqual(p.turns, [])
  t.mock.timers.tick(2900)
  await settle()
  assert.deepEqual(p.turns, [])
  await p.hears('thread', { turns: [], state: 'concierge' })
  await open
  await settle()
  assert.deepEqual(p.said(), ['A gift'])
  p.posts[0].answer('A candle.')
  await asked
})

test('a replay that comes after the question was sent does not take it off the panel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  const asked = p.dispatch('ask', 'A gift')
  await p.given()
  t.mock.timers.tick(3000)
  await open
  await settle()
  assert.deepEqual(p.turns, [['visitor', 'A gift']])
  const before = { author: 'visitor', body: 'Earlier', at: 1 }
  await p.hears('thread', { turns: [before], state: 'concierge' })
  assert.deepEqual(p.said(), ['Earlier', 'A gift'])
  // The hub has it now, so the next replay shows it once.
  const turn = { author: 'visitor', body: 'A gift', at: 2, ref: p.refs[0] }
  await p.hears('thread', { turns: [before, turn], state: 'concierge' })
  assert.deepEqual(p.said(), ['Earlier', 'A gift'])
  p.posts[0].answer('A candle.')
  await asked
  // Once the hub has echoed the answer, the record alone counts.
  await p.hears('turn', { author: 'concierge', body: 'A candle.', at: 3, ref: p.refs[1] })
  await p.hears('thread', { turns: [before, turn], state: 'concierge' })
  assert.deepEqual(p.said(), ['Earlier', 'A gift'])
})

test('an answer to a question from before a reset is dropped', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened()
  await open
  const old = p.dispatch('ask', 'Old')
  await settle()
  const reset = p.dispatch('reset')
  await settle()
  await p.opened()
  await reset
  const next = p.dispatch('ask', 'New')
  await settle()
  p.posts[0].answer('For the old one.')
  await old
  assert.deepEqual(p.said(), ['New'])
  assert.equal(p.state.pending, true)
  assert.ok(!p.turns.some(([, text]) => text === 'For the old one.'))
  p.posts[1].answer('For the new one.')
  await next
  assert.deepEqual(p.said(), ['New', 'For the new one.'])
})

test('a reset while the conversation opens still ends with a conversation', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  const reset = p.dispatch('reset')
  await settle()
  assert.equal(p.opening.length, 2)
  await p.opened(0, 'OLD')
  assert.equal(p.state.conversation, '')
  await p.opened(1, 'NEW')
  await Promise.all([open, reset])
  assert.equal(p.state.conversation, 'NEW')
})

test('asking for a person who is on the thread does not ask again', async () => {
  const p = await panel()
  p.live.thread.code = 'CODE0'
  p.commit('threadState', { threadState: 'with_operator', operatorName: 'Sam' })
  await p.dispatch('talk')
  assert.deepEqual(p.turns, [])
  assert.equal(p.state.threadState, 'with_operator')
})

test('the concierge is quiet while a person is waited for, and answers again after', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened()
  await open
  const thinking = p.dispatch('ask', 'A gift')
  await settle()
  await p.dispatch('talk')
  p.posts[0].answer('Too late.')
  await thinking
  assert.equal(p.state.pending, false)
  assert.ok(!p.said().includes('Too late.'))
  await p.dispatch('ask', 'For my sister')
  assert.equal(p.posts.length, 1)
  assert.deepEqual(p.turns.at(-1), ['visitor', 'For my sister'])
  await p.hears('state', { state: 'concierge' })
  p.dispatch('ask', 'Never mind')
  await settle()
  assert.equal(p.posts.length, 2)
})

test('after the hub lets go of the conversation, the next question opens another', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened()
  await open
  await p.hears('operator', { name: 'Sam' })
  p.live.thread.code = ''
  await p.hears('ended')
  assert.equal(p.state.threadState, 'concierge')
  assert.equal(p.state.operatorName, '')
  const asked = p.dispatch('ask', 'Hello?')
  await settle()
  assert.equal(p.opening.length, 2)
  await p.opened(1, 'NEW')
  await settle()
  assert.equal(p.state.conversation, 'NEW')
  assert.deepEqual(p.turns, [['visitor', 'Hello?']])
  p.posts[0].answer('Hi.')
  await asked
  assert.deepEqual(p.said(), ['Hello?', 'Hi.'])
})

test('a person who cannot come leaves the shopper with the concierge, and says why', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened()
  await open
  await p.dispatch('talk')
  assert.equal(p.state.threadState, 'waiting')
  await p.hears('refused', { message: 'No operator session is open for this visit.' })
  assert.equal(p.state.threadState, 'concierge')
  assert.match(p.state.messages.at(-1).text, /No operator session/)
})

test('asking for a person on a socket that is down keeps the concierge, and says so', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened()
  await open
  p.live.up = false
  await p.dispatch('talk')
  assert.equal(p.state.threadState, 'concierge')
  assert.match(p.state.messages.at(-1).text, /live connection is down/)
  p.live.up = true
  await p.dispatch('talk')
  assert.equal(p.state.threadState, 'waiting')
  // The operators still have it until the hub hears of a cancel.
  p.live.up = false
  await p.dispatch('cancelWait')
  assert.equal(p.state.threadState, 'waiting')
  p.live.up = true
  await p.dispatch('cancelWait')
  assert.equal(p.state.threadState, 'concierge')
})

test('an answer for a conversation that ended does not go on the one after it', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened(0, 'OLD')
  await open
  const asked = p.dispatch('ask', 'A gift')
  await settle()
  p.live.thread.code = ''
  await p.hears('ended')
  const again = p.dispatch('openPanel')
  await settle()
  await p.opened(1, 'NEW')
  await again
  // A question for the new one does not wait for the old answer, nor does
  // that answer end its wait.
  const next = p.dispatch('ask', 'A lamp')
  await settle()
  assert.equal(p.posts.length, 2)
  const before = p.turns.length
  p.posts[0].answer('For the old one.')
  await asked
  assert.equal(p.turns.length, before)
  assert.ok(!p.said().includes('For the old one.'))
  assert.equal(p.state.pending, true)
  p.posts[1].answer('For the new one.')
  await next
  assert.equal(p.said().at(-1), 'For the new one.')
  assert.equal(p.state.pending, false)
})

test('an answer for a conversation that ended still shows when no other took its place', async () => {
  const p = await panel()
  const open = p.dispatch('openPanel')
  await settle()
  await p.opened()
  await open
  const asked = p.dispatch('ask', 'A gift')
  await settle()
  p.live.thread.code = ''
  await p.hears('ended')
  p.posts[0].answer('Here you go.')
  await asked
  assert.deepEqual(p.said(), ['A gift', 'Here you go.'])
})
