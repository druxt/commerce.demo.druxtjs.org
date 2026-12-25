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
  const live = {
    session: 'SESS22',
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
    turn: (author, text) => turns.push([author, text]),
    wait: () => turns.push(['wait']),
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
  }
  const dispatch = async (type, payload) =>
    store.actions[type].call(app, { state, commit, dispatch, getters, rootState }, payload)
  const rootState = { cart: { lines: [] }, catalogue: { items: [] } }
  // The hub gives the code, then replays the thread.
  const opened = async (n = opening.length - 1, code = `CODE${n}`) => {
    live.thread.code = code
    opening[n].resolve(code)
    await settle()
    for (const fn of [...listeners]) fn('thread', { turns: [], state: 'concierge' })
    await settle()
  }
  const said = () =>
    state.messages
      .filter((m) => m.role !== 'sys')
      .map((m) => m.text)
      .slice(1)
  return { state, commit, dispatch, live, opening, opened, posts, turns, said }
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
