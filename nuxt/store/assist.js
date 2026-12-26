// The assist panel: open or not, the thread, and what the catalogue is
// filtered to. The concierge answers through `/_assist` on this origin. The
// thread itself lives on the hub and in Drupal when the live layer is there:
// every turn goes out on the socket and comes back as the record; the panel
// shows the greeting locally and the rest as it arrives.

const GREETING =
  'I know every product in the store. Tell me who it is for or what it needs to do, and I will narrow it down. Ask for a person any time.'
const CHIPS = ['A gift under $40', 'Furnishing a dining room', 'Something to read', 'For a kid, outdoors', 'Talk to a person']
const SCRIPTED_DELAY = 400
// How long a question waits for the hub's replay once the conversation is open.
const REPLAY_WAIT = 3000
const OFFLINE = 'The live connection is down. Try again in a moment.'

// The conversation being opened, which a question waits for.
let connecting
// Goes up with every reset, so an answer knows whether its question still stands.
let generation = 0
// The question the concierge is thinking about.
let thinking

/** A name for a turn this tab sends: its id in Drupal, which a replay has. */
const turnRef = () =>
  'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))

const greeting = () => ({ role: 'bot', text: GREETING, chips: CHIPS, at: 0 })

const fallbackId = () => {
  try {
    let id = window.sessionStorage.getItem('druxtAssistConversation')
    if (!id) {
      id = Math.random().toString(36).slice(2) + Date.now().toString(36)
      window.sessionStorage.setItem('druxtAssistConversation', id)
    }
    return id
  } catch (e) {
    return ''
  }
}

export const state = () => ({
  open: false,
  pending: false,
  seed: '',
  conversation: '',
  // The thread as shown: the greeting, then what the socket delivered, or
  // what this tab did when the live layer is absent.
  messages: [greeting()],
  threadState: 'concierge',
  operatorName: '',
  waitingSince: 0,
  picksShown: [],
})

export const getters = {
  productCount: (state, getters, rootState) => rootState.catalogue.items.length,
  withOperator: (state) => state.threadState === 'with_operator',
  // A person has the thread or was asked for, and the concierge is quiet.
  paused: (state) => state.threadState !== 'concierge',
}

/** A hub turn as a panel message. */
const fromTurn = (turn) => ({
  role: turn.author === 'visitor' ? 'user' : 'bot',
  who: turn.author === 'operator' ? `${turn.by || 'operator'} · operator` : '',
  text: turn.body,
  picks: turn.picks,
  at: turn.at,
})

export const mutations = {
  open(state, seed) {
    state.open = true
    state.seed = seed || ''
  },
  close(state) {
    state.open = false
    state.seed = ''
  },
  pending(state, on) {
    state.pending = on
  },
  conversation(state, id) {
    state.conversation = id
  },
  push(state, message) {
    state.messages = [...state.messages, { at: Date.now(), ...message }]
  },
  // The hub's record, then what this tab sent that the record does not have
  // yet: a replay that comes late does not take a question off the panel.
  thread(state, { turns, threadState, operatorName, waitingSince }) {
    const has = new Set(turns.map((turn) => turn.ref).filter(Boolean))
    const unheard = state.messages.filter((m) => m.unheard && !has.has(m.unheard))
    state.messages = [greeting(), ...turns.map(fromTurn), ...unheard]
    state.threadState = threadState
    state.operatorName = operatorName || ''
    state.waitingSince = threadState === 'waiting' ? waitingSince || Date.now() : 0
  },
  // The hub has a turn this tab sent.
  heard(state, ref) {
    state.messages = state.messages.map((m) => (m.unheard === ref ? { ...m, unheard: '' } : m))
  },
  threadState(state, { threadState, operatorName }) {
    state.threadState = threadState
    if (operatorName !== undefined) state.operatorName = operatorName
    state.waitingSince = threadState === 'waiting' ? Date.now() : 0
  },
  // The hub let go of the conversation. What was said stays on the panel, and
  // the next question opens another.
  ended(state) {
    state.conversation = ''
    state.threadState = 'concierge'
    state.operatorName = ''
    state.waitingSince = 0
  },
  picksShown(state, skus) {
    state.picksShown = skus
  },
  reset(state) {
    state.messages = [greeting()]
    state.picksShown = []
    state.pending = false
    state.threadState = 'concierge'
    state.operatorName = ''
    state.waitingSince = 0
    state.conversation = ''
  },
}

export const actions = {
  // Open the panel and, with the live layer, the conversation on the hub.
  // A seeded question waits for the conversation, so it goes on the thread.
  async openPanel({ commit, state, dispatch }, { seed } = {}) {
    commit('open', seed)
    if (connecting || !state.conversation) await dispatch('connect')
    if (seed && state.open && state.seed === seed) await dispatch('ask', seed)
  },

  // One opening at a time, however many ask for it.
  connect({ dispatch }) {
    if (!connecting) {
      const opening = dispatch('openThread').finally(() => {
        if (connecting === opening) connecting = undefined
      })
      connecting = opening
    }
    return connecting
  },

  // Resolves once the hub has replayed the thread, which replaces what the
  // panel shows, so a question asked after it is not wiped by it.
  async openThread({ commit, state }) {
    const live = this.$live
    const opened = generation
    // A question from the conversation before this one is let go of, so its
    // answer does not land here and this one can be asked something.
    if (thinking) {
      thinking = undefined
      commit('pending', false)
    }
    if (!live) return commit('conversation', fallbackId())
    let stop = () => {}
    let replayBy
    const replayed = new Promise((resolve) => {
      stop = live.onThread((type) => type === 'thread' && resolve())
      replayBy = () => setTimeout(resolve, REPLAY_WAIT)
    })
    try {
      const code = await live.openConversation(this.$router.currentRoute.fullPath)
      if (opened !== generation) return
      replayBy()
      commit('conversation', code)
      if (!state.listening) {
        state.listening = true
        live.onThread((type, payload) => {
          if (type === 'thread') commit('thread', { turns: payload.turns || [], threadState: payload.state, operatorName: payload.operatorName, waitingSince: payload.waitingSince })
          // This tab shows the visitor's and the concierge's turns as it sends
          // them, and the hub echoes them back. Only the operator's are new here.
          if (type === 'turn' && payload.ref) commit('heard', payload.ref)
          if (type === 'turn' && payload.author === 'operator') {
            commit('push', fromTurn(payload))
            commit('pending', false)
          }
          if (type === 'operator') {
            commit('push', { role: 'sys', text: `${payload.name} joined · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` })
            commit('threadState', { threadState: 'with_operator', operatorName: payload.name })
          }
          if (type === 'ended') commit('ended')
          if (type === 'refused') {
            commit('push', { role: 'sys', text: payload.message })
            commit('threadState', { threadState: 'concierge' })
          }
          if (type === 'state') commit('threadState', { threadState: payload.state })
          if (type === 'handback') {
            commit('push', { role: 'sys', text: 'The concierge is back on the thread.' })
            commit('threadState', { threadState: 'concierge', operatorName: '' })
          }
        })
      }
      await replayed
    } catch (e) {
      if (opened === generation) commit('conversation', fallbackId())
    } finally {
      stop()
    }
  },

  closePanel({ commit }) {
    commit('close')
  },

  // One turn: the question goes on the thread, the answer follows. With a
  // person on the thread, or asked for, the question goes to them and the
  // concierge is quiet. A scripted answer waits out a short delay so it reads as considered.
  async ask({ commit, state, getters, rootState, dispatch }, message) {
    const text = String(message || '').trim()
    if (!text || state.pending) return
    const asked = generation
    // The conversation before this one ended while the panel was open.
    if (this.$live && !state.conversation && !connecting) dispatch('connect')
    // A question asked while the conversation opens goes on the thread after
    // the replay, which would take it off again.
    if (connecting) {
      commit('pending', true)
      await connecting
      if (asked !== generation) return
      commit('pending', false)
    }
    const live = this.$live
    // Shown as it is sent. Without a thread there is no hub to hear it.
    const say = (message, author, picks, extra) => {
      const ref = live && live.thread.code ? turnRef() : ''
      commit('push', { ...message, unheard: ref })
      if (ref) live.turn(author, message.text, picks, { ...extra, ref })
    }
    say({ role: 'user', text }, 'visitor', undefined, { route: this.$router.currentRoute.fullPath, cartCount: rootState.cart.lines.length })
    if (getters.paused) return
    commit('pending', true)
    const question = {}
    thinking = question
    const started = Date.now()
    let answer
    try {
      const res = await this.$druxt.axios.post(
        '/_assist',
        { message: text, conversation: state.conversation },
        { headers: { 'Content-Type': 'application/json' }, validateStatus: () => true }
      )
      answer = res.data && res.data.picks ? res.data : null
    } catch (e) {
      answer = null
    }
    if (!answer) answer = { note: 'The concierge is away; here is what people buy most.', picks: [], source: 'scripted' }
    if (answer.source !== 'model') {
      const wait = SCRIPTED_DELAY - (Date.now() - started)
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    }
    // The conversation was reset, or ended and another took its place: this
    // answers a question that is gone. When one ended with none in its place,
    // the answer still shows.
    if (asked !== generation || thinking !== question) return
    thinking = undefined
    // A person was asked for, or arrived, while the concierge thought: their
    // thread, not its.
    if (getters.paused) return commit('pending', false)
    say({ role: 'bot', text: answer.note, picks: answer.picks, source: answer.source }, 'concierge', answer.picks)
    commit('pending', false)
  },

  // Ask for a person. The session's consoles hear it; without a session
  // there is nobody to hear, and the panel says so instead.
  async talk({ commit, getters }) {
    const asked = generation
    if (connecting) await connecting
    // They are already here, or the thread this was asked on is gone.
    if (getters.withOperator || asked !== generation) return
    const live = this.$live
    if (!live || !live.session || !live.thread.code) {
      return commit('push', { role: 'sys', text: 'Our people join during live demos. The concierge has you until then.' })
    }
    const say = (role, author, text) => {
      const ref = turnRef()
      commit('push', { role, text, unheard: ref })
      return live.turn(author, text, undefined, { ref })
    }
    // Nobody hears it on a socket that is down, so the concierge goes on.
    if (!say('user', 'visitor', 'Can I talk to a person?')) return commit('push', { role: 'sys', text: OFFLINE })
    say('bot', 'concierge', 'Asking the operator. They get this thread as it is, with what you asked.')
    if (live.wait()) commit('threadState', { threadState: 'waiting' })
    else commit('push', { role: 'sys', text: OFFLINE })
  },

  cancelWait({ commit }) {
    // An operator can still take a thread whose cancel was lost.
    if (this.$live && !this.$live.cancelWait()) return commit('push', { role: 'sys', text: OFFLINE })
    commit('threadState', { threadState: 'concierge' })
  },

  // The catalogue narrowed to the picks, by a route change and nothing else.
  showPicks({ commit }, skus) {
    commit('picksShown', skus)
    this.$router.push({ path: '/catalogue', query: { picks: skus.join(',') } })
  },

  async reset({ commit, dispatch }) {
    generation += 1
    // One still opening is for the thread that goes.
    connecting = undefined
    if (this.$live) this.$live.resetConversation()
    commit('reset')
    await dispatch('connect')
  },
}
