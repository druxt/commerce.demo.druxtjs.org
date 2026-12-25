// The session's assist threads, as the hub tells them: waiting ones to
// claim, claimed ones to answer. The console joins a thread's room to claim
// it and speaks on it as the operator.
export const state = () => ({
  threads: [],
  selected: '',
  following: '',
  error: '',
  picks: null,
  asking: false,
})

export const getters = {
  waiting: (state) => state.threads.filter((t) => t.state === 'waiting'),
  claimed: (state) => state.threads.filter((t) => t.state === 'with_operator'),
  others: (state) => state.threads.filter((t) => t.state === 'concierge'),
  current: (state) => state.threads.find((t) => t.code === state.selected) || null,
}

export const mutations = {
  threads(state, list) {
    state.threads = list
  },
  thread(state, t) {
    const known = state.threads.some((x) => x.code === t.code)
    state.threads = known
      ? state.threads.map((x) => (x.code === t.code ? t : x))
      : [...state.threads, t]
  },
  select(state, code) {
    state.selected = code
    state.picks = null
  },
  following(state, code) {
    state.following = code
  },
  error(state, message) {
    state.error = message
  },
  picks(state, picks) {
    state.picks = picks
  },
  asking(state, on) {
    state.asking = on
  },
}

// The followed session's socket listeners, removed when the console unfollows it.
let listeners = []
const stopListening = () => {
  listeners.forEach((off) => off())
  listeners = []
}

const bearer = (auth) =>
  String((auth.strategy.token && auth.strategy.token.get()) || '').replace(/^Bearer\s+/i, '')

// The rooms of the threads this console claimed.
const claimed = new Set()
// The claims not answered yet, each by its room with a way to end it.
const claiming = new Map()

const CLAIM_MS = 10000
const OFFLINE = 'The live connection is down. Try again in a moment.'

// Questions put to the concierge, so an answer can tell whether it is the latest.
let asks = 0

export const actions = {
  // Follow a session's threads. Called when the session attaches.
  follow({ state, commit }, code) {
    if (!code || state.following === code) return
    commit('following', code)
    const sockets = this.$sockets
    stopListening()
    const on = (type, fn) =>
      listeners.push(sockets.on(type, (m) => m.channel === 'assist:new' && fn(m.payload)))
    on('threads', (p) => p.session === code && commit('threads', p.threads))
    on('assist:waiting', (t) => t.session === code && commit('thread', t))
    on('assist:thread', (t) => t.session === code && commit('thread', t))
    const list = () =>
      sockets.send('list', 'assist:new', { token: bearer(this.$auth), session: code })
    listeners.push(sockets.on('hello', list))
    sockets.join('assist:new')
    list()
  },

  // Signed out, or the session ended: nothing of its threads is heard here
  // after this, and the ones this console had go back to the concierge.
  unfollow({ commit }) {
    stopListening()
    const sockets = this.$sockets
    const channels = ['assist:new', ...claimed, ...claiming.keys()]
    claiming.forEach((end) => end())
    claimed.forEach((channel) => sockets.leave(channel))
    claimed.clear()
    sockets.leave('assist:new')
    // The hub keeps a socket's rooms while it reconnects, so one that is down
    // leaves them when it is back.
    if (!sockets.send('leave', 'assist:new')) {
      const off = sockets.on('hello', () => {
        off()
        channels.forEach((channel) => sockets.send('leave', channel))
      })
    }
    commit('following', '')
    commit('threads', [])
    commit('select', '')
    commit('error', '')
  },

  // Claim a thread: join its room, then prove the operator. A claim sent on a
  // closed socket is lost, so it has a deadline.
  claim({ commit }, code) {
    const sockets = this.$sockets
    const channel = `assist:${code}`
    commit('error', '')
    return new Promise((resolve) => {
      const done = (won, message) => {
        clearTimeout(timer)
        offOp()
        offErr()
        claiming.delete(channel)
        if (won) claimed.add(channel)
        else {
          sockets.leave(channel)
          commit('error', message)
        }
        resolve(won)
      }
      const timer = setTimeout(() => done(false, OFFLINE), CLAIM_MS)
      const offOp = sockets.on('operator', (m) => m.channel === channel && done(true))
      const offErr = sockets.on(
        'error',
        (m) => m.channel === channel && done(false, m.payload.message)
      )
      claiming.set(channel, () => done(false, ''))
      sockets.join(channel)
      sockets.send('claim', channel, { token: bearer(this.$auth) })
    })
  },

  // An operator's turn, with picks to forward if any. Whether it went out, so
  // the page keeps what did not.
  say({ commit }, { code, text, picks }) {
    const sent = this.$sockets.send('turn', `assist:${code}`, { author: 'operator', text, picks })
    commit('error', sent ? '' : OFFLINE)
    return sent
  },

  handback({ commit }, code) {
    const channel = `assist:${code}`
    // The thread is still this console's until the hub hears of it.
    if (!this.$sockets.send('handback', channel, {})) return commit('error', OFFLINE)
    this.$sockets.leave(channel)
    claimed.delete(channel)
    commit('select', '')
  },

  // The concierge's picks for a question, to forward. Through this origin's
  // proxy to the storefront's route, with the operator's token. Only the
  // answer to the latest question is applied, and an older one that
  // finishes first changes nothing.
  async askConcierge({ commit, state }, question) {
    const code = state.selected
    const ask = ++asks
    commit('asking', true)
    commit('error', '')
    commit('picks', null)
    try {
      const res = await this.$axios.post(
        '/_assist',
        { message: question, conversation: `operator:${code}` },
        { headers: { 'Content-Type': 'application/json' }, validateStatus: () => true }
      )
      // A newer question was asked, or another thread opened, while it thought:
      // these picks are not for it.
      if (ask !== asks || state.selected !== code) return
      const picks = res.data && res.data.picks ? res.data.picks : []
      commit('picks', {
        question,
        note: (res.data || {}).note || '',
        picks: picks.map((p) => ({ ...p, on: true })),
      })
    } catch (e) {
      if (ask === asks && state.selected === code) commit('error', 'The concierge did not answer.')
    } finally {
      if (ask === asks) commit('asking', false)
    }
  },
}
