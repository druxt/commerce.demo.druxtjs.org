import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { assistHandler } from '../../nuxt/server/live/assist.js'
import { fakeHub, client, errorsTo } from './fake-hub.mjs'

const operatorToken = 'op-token-1234567890abcdef'
const secret = 'assist-test-secret'
const keyOf = (code) => createHmac('sha256', secret).update(`assist:${code}`).digest('base64url')
const accountOf = async (url, bearer) =>
  bearer === operatorToken ? { sub: '2', name: 'Sam', roles: ['authenticated', 'operator'] } : null
const drupalStub = (rows = {}) => {
  const writes = []
  return {
    writes,
    post: async (path, document) => {
      writes.push(['POST', path, document])
      return { data: { id: `id-${writes.length}` } }
    },
    patch: async (path, document) => {
      writes.push(['PATCH', path, document])
      return {}
    },
    get: async (path) => {
      writes.push(['GET', path])
      const row = rows[path.split('?')[0]]
      return (typeof row === 'function' ? row(path) : row) || { data: [] }
    },
  }
}
const registry = { get: (code) => (code === 'SESS22' ? { code } : undefined) }
const setup = (drupal = drupalStub(), options = {}) => {
  const hub = fakeHub()
  // The real hub lets handlers reach clients by id.
  hub.clients = new Map()
  const enter = hub.enter
  hub.enter = (handler, channel, c) => {
    hub.clients.set(c.id, c)
    return enter(handler, channel, c)
  }
  // A source that moves, so a second conversation gets a second code.
  let n = 0
  const rand = () => ((n++ % 7) + 0.5) / 32
  const handler = assistHandler({
    drupal,
    drupalUrl: 'http://drupal',
    accountOf,
    registry,
    rand,
    secret,
    ...options,
  })
  return { hub, handler, drupal }
}
const open = async ({ hub, handler }, visitor, session = 'SESS22') => {
  await hub.enter(handler, 'assist:new', visitor)
  await handler.message(hub, 'assist:new', visitor, 'open', { session, route: '/product/x' })
  const code = hub.sent.find((m) => m.to === visitor.id && m.type === 'conversation').payload.code
  await hub.enter(handler, `assist:${code}`, visitor)
  return code
}
// A tab that comes back: it joins, then shows the key.
const resume = async ({ hub, handler }, visitor, code, key = keyOf(code)) => {
  await hub.enter(handler, `assist:${code}`, visitor)
  await handler.message(hub, `assist:${code}`, visitor, 'resume', { key })
}
const watch = async ({ hub, handler }, console_, session = 'SESS22') => {
  await hub.enter(handler, 'assist:new', console_)
  await handler.message(hub, 'assist:new', console_, 'list', { token: operatorToken, session })
}

test('a visitor opens a conversation, turns are written and replayed on a new join', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  assert.equal(code.length, 6)
  assert.equal(s.drupal.writes[0][1], '/jsonapi/message/conversation')
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'visitor',
    text: 'Something to read',
  })
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'concierge',
    text: 'Three classics.',
    picks: [{ sku: 'book-alice-hard-copy', why: 'short' }],
  })
  const chats = s.drupal.writes.filter((w) => w[1] === '/jsonapi/message/chat')
  assert.equal(chats.length, 2)
  assert.equal(chats[1][2].data.attributes.field_author, 'concierge')
  assert.equal(JSON.parse(chats[1][2].data.attributes.field_picks)[0].sku, 'book-alice-hard-copy')
  assert.equal(
    chats[1][2].data.relationships.field_conversation.data.id,
    s.drupal.writes[0][2].data.id
  )
  assert.equal(s.hub.sent.find((m) => m.type === 'conversation').payload.key, keyOf(code))
  // The same tab after a reload: the thread comes back.
  const again = client('v2')
  await resume(s, again, code)
  const thread = s.hub.sent.filter((m) => m.to === 'v2' && m.type === 'thread').pop().payload
  assert.deepEqual(
    thread.turns.map((t) => t.author),
    ['visitor', 'concierge']
  )
  assert.equal(thread.state, 'concierge')
})

test('a dead code is refused and a stranger cannot speak in a thread', async () => {
  const s = setup()
  // Joining says nothing about a code, and nobody without a key or a token
  // makes the hub ask Drupal about one.
  const x = client('x')
  const dead = 'assist:ZZZZZZ'
  await s.hub.enter(s.handler, dead, x)
  assert.deepEqual(errorsTo(s.hub, 'x'), [])
  await s.handler.message(s.hub, dead, x, 'resume', { key: 'guess' })
  await s.handler.message(s.hub, dead, x, 'claim', { token: 'guess' })
  await s.handler.message(s.hub, dead, x, 'turn', { text: 'hi' })
  assert.deepEqual(errorsTo(s.hub, 'x'), [
    'That conversation is not yours, or has ended.',
    'Only an operator can claim a thread.',
    'This is not your conversation.',
  ])
  assert.deepEqual(s.drupal.writes, [])
  await s.handler.message(s.hub, dead, x, 'resume', { key: keyOf('ZZZZZZ') })
  assert.equal(errorsTo(s.hub, 'x').at(-1), 'That conversation has ended.')
  const code = await open(s, client('v'))
  const stranger = client('s')
  await s.handler.message(s.hub, `assist:${code}`, stranger, 'turn', {
    author: 'visitor',
    text: 'hi',
  })
  assert.deepEqual(errorsTo(s.hub, 's'), ['This is not your conversation.'])
  assert.equal(s.handler.threads.get(code).turns.length, 0)
})

test('waiting reaches only the consoles on the session, a claim needs an operator, then the two talk', async () => {
  const s = setup()
  const c = client('c')
  await watch(s, c)
  const other = client('o2')
  await s.hub.enter(s.handler, 'assist:new', other)
  await s.handler.message(s.hub, 'assist:new', other, 'list', { token: 'nope', session: 'SESS22' })
  assert.equal(errorsTo(s.hub, 'o2').length, 1)
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'visitor',
    text: 'Can I talk to a person?',
  })
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const waiting = s.hub.sent.filter((m) => m.type === 'assist:waiting')
  assert.deepEqual(
    waiting.map((m) => m.to),
    ['c']
  )
  assert.equal(waiting[0].payload.question, 'Can I talk to a person?')
  assert.equal(waiting[0].payload.turns.length, 1)
  assert.equal(s.handler.threads.get(code).state, 'waiting')
  // The console opens the thread and claims it; a shopper token cannot.
  await s.hub.enter(s.handler, `assist:${code}`, c)
  await s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: 'bad' })
  assert.ok(errorsTo(s.hub, 'c').includes('Only an operator can claim a thread.'))
  await s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  const joined = s.hub.sent.find((m) => m.type === 'operator')
  assert.deepEqual(joined.payload, { code, name: 'Sam' })
  assert.equal(s.handler.threads.get(code).state, 'with_operator')
  // The visitor's panel stops relaying the concierge; the operator's turn reaches the room.
  s.hub.sent.length = 0
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'concierge',
    text: 'should be dropped',
  })
  assert.equal(s.hub.sent.filter((m) => m.type === 'turn').length, 0)
  await s.handler.message(s.hub, `assist:${code}`, c, 'turn', {
    author: 'operator',
    text: 'Hi, Sam here.',
    picks: [{ sku: 'candle4', why: 'a candle' }],
  })
  const turn = s.hub.sent.find((m) => m.type === 'turn')
  assert.equal(turn.payload.author, 'operator')
  assert.equal(turn.payload.by, 'Sam')
  assert.equal(turn.payload.picks[0].sku, 'candle4')
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'operator',
    text: 'impostor',
  })
  assert.ok(errorsTo(s.hub, 'v').includes('A visitor is not the operator.'))
  // Hand back: the concierge answers again.
  await s.handler.message(s.hub, `assist:${code}`, c, 'handback', {})
  assert.equal(s.handler.threads.get(code).state, 'concierge')
  assert.ok(s.hub.sent.some((m) => m.type === 'handback'))
})

test('a visitor with no session cannot wait, and cancel returns to the concierge', async () => {
  const s = setup()
  const lone = client('l')
  const code = await open(s, lone, '')
  await s.handler.message(s.hub, `assist:${code}`, lone, 'wait', {})
  assert.deepEqual(errorsTo(s.hub, 'l'), ['No operator session is open for this visit.'])
  const v = client('v')
  const code2 = await open(s, v)
  await s.handler.message(s.hub, `assist:${code2}`, v, 'wait', {})
  await s.handler.message(s.hub, `assist:${code2}`, v, 'cancel', {})
  assert.equal(s.handler.threads.get(code2).state, 'concierge')
  const states = s.hub.sent.filter((m) => m.type === 'state').map((m) => m.payload.state)
  assert.deepEqual(states, ['waiting', 'concierge'])
})

test('a thread the hub forgot comes back from Drupal', async () => {
  const drupal = drupalStub({
    '/jsonapi/message/conversation': {
      data: [
        {
          id: 'conv-1',
          attributes: { field_code: 'ABCDEF', field_session: 'SESS22', field_state: 'waiting' },
        },
      ],
    },
    // Drupal answers newest first, as the hub asks it to.
    '/jsonapi/message/chat': {
      data: [
        {
          attributes: {
            field_author: 'visitor',
            field_body: 'hello',
            field_picks: '',
            created: '2026-10-12T00:00:00+00:00',
          },
        },
        {
          attributes: {
            field_author: 'concierge',
            field_body: 'hi',
            field_picks: '[{"sku":"whtsh","why":"soft"}]',
            created: '2026-10-12T00:00:01+00:00',
          },
        },
        {
          attributes: {
            field_author: 'concierge',
            field_body: 'these',
            field_picks: '[{"sku":',
            created: '2026-10-12T00:00:02+00:00',
          },
        },
      ].reverse(),
    },
  })
  const s = setup(drupal)
  const v = client('v')
  await resume(s, v, 'ABCDEF')
  const thread = s.hub.sent.find((m) => m.type === 'thread').payload
  assert.equal(thread.state, 'waiting')
  // Drupal does not keep when the wait began, so it counts from the recovery.
  assert.ok(thread.waitingSince > 0)
  assert.equal(thread.turns.length, 3)
  assert.equal(thread.turns[1].picks[0].sku, 'whtsh')
  // Picks that do not parse lose only themselves.
  assert.equal(thread.turns[2].body, 'these')
  assert.equal(thread.turns[2].picks, undefined)
  // The recovered thread is the visitor's to continue.
  await s.handler.message(s.hub, 'assist:ABCDEF', v, 'turn', {
    author: 'visitor',
    text: 'still here',
  })
  assert.equal(s.handler.threads.get('ABCDEF').turns.length, 4)
})

test('an operator claims only a thread on a session that is open', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v, '')
  const c = client('c')
  await s.hub.enter(s.handler, `assist:${code}`, c)
  await s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  assert.ok(errorsTo(s.hub, 'c').includes('Only an operator on the session can claim its threads.'))
  assert.equal(s.handler.threads.get(code).operator, null)
})

test('a console that joins a thread with no visitor in it claims it as the operator, and the visitor comes back', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  // The visitor's tab goes, so the thread has nobody in its visitor slot.
  await s.hub.exit(s.handler, `assist:${code}`, v)
  const c = client('c')
  await watch(s, c)
  await s.hub.enter(s.handler, `assist:${code}`, c)
  await s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await s.handler.message(s.hub, `assist:${code}`, c, 'turn', {
    author: 'operator',
    text: 'Sam here.',
  })
  assert.deepEqual(errorsTo(s.hub, 'c'), [])
  assert.equal(s.handler.threads.get(code).turns.pop().author, 'operator')
  // The visitor reloads and can answer.
  const back = client('v2')
  await resume(s, back, code)
  await s.handler.message(s.hub, `assist:${code}`, back, 'turn', {
    author: 'visitor',
    text: 'Thanks.',
  })
  assert.deepEqual(errorsTo(s.hub, 'v2'), [])
  assert.equal(s.handler.threads.get(code).turns.pop().author, 'visitor')
})

test('a thread replayed while it waits says when the wait began', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const since = s.handler.threads.get(code).waitingSince
  assert.ok(since > 0)
  const again = client('v2')
  await resume(s, again, code)
  const thread = s.hub.sent.filter((m) => m.to === 'v2' && m.type === 'thread').pop().payload
  assert.equal(thread.state, 'waiting')
  assert.equal(thread.waitingSince, since)
})

test('a code alone shows nothing: a stranger who joins hears no turns and cannot take the visitor slot', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  const stranger = client('s')
  await s.hub.enter(s.handler, `assist:${code}`, stranger)
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'visitor',
    text: 'my address is...',
  })
  assert.deepEqual(
    s.hub.sent.filter((m) => m.to === 's').map((m) => m.type),
    []
  )
  assert.ok(s.hub.sent.some((m) => m.to === 'v' && m.type === 'turn'))
  // The visitor's tab goes; the stranger still cannot speak, nor resume with a guess.
  await s.hub.exit(s.handler, `assist:${code}`, v)
  await s.handler.message(s.hub, `assist:${code}`, stranger, 'turn', {
    author: 'visitor',
    text: 'hi',
  })
  await s.handler.message(s.hub, `assist:${code}`, stranger, 'resume', { key: keyOf('ZZZZZZ') })
  await s.handler.message(s.hub, `assist:${code}`, stranger, 'resume', {})
  assert.deepEqual(errorsTo(s.hub, 's'), [
    'This is not your conversation.',
    'That conversation is not yours, or has ended.',
    'That conversation is not yours, or has ended.',
  ])
  assert.ok(!s.hub.sent.some((m) => m.to === 's' && m.type === 'thread'))
  assert.equal(s.handler.threads.get(code).visitor, null)
})

test('the handler will not start without a secret to sign keys with', () => {
  assert.throws(() => assistHandler({ drupal: drupalStub(), accountOf, registry }), /secret/)
})

test('a recovered thread keeps its newest turns, read newest first across pages', async () => {
  const chat = (n) => ({
    attributes: {
      field_author: 'visitor',
      field_body: `turn ${n}`,
      field_picks: '',
      created: '2026-10-12T00:00:00+00:00',
    },
  })
  // 230 rows, newest first: 230, 229, ... in pages of 50.
  const page = (path) => {
    const at = Number((path.match(/page\[offset\]=(\d+)/) || [])[1] || 0)
    const data = []
    for (let n = 230 - at; n > 230 - at - 50 && n > 0; n--) data.push(chat(n))
    const next =
      at + 50 < 230 ? `http://drupal/jsonapi/message/chat?page[offset]=${at + 50}` : undefined
    return { data, links: next ? { next: { href: next } } : {} }
  }
  const drupal = drupalStub({
    '/jsonapi/message/conversation': {
      data: [
        {
          id: 'conv-1',
          attributes: { field_code: 'ABCDEF', field_session: '', field_state: 'concierge' },
        },
      ],
    },
    '/jsonapi/message/chat': page,
    'http://drupal/jsonapi/message/chat': page,
  })
  const s = setup(drupal)
  await resume(s, client('v'), 'ABCDEF')
  const turns = s.hub.sent.find((m) => m.type === 'thread').payload.turns
  assert.equal(turns.length, 200)
  assert.equal(turns[0].body, 'turn 31')
  assert.equal(turns[199].body, 'turn 230')
  const first = drupal.writes.find(
    (w) => w[0] === 'GET' && w[1].includes('/jsonapi/message/chat')
  )[1]
  assert.match(first, /sort=-created,-drupal_internal__mid/)
})

test('two calls for a forgotten code share one recovery', async () => {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  let reads = 0
  const drupal = drupalStub({
    '/jsonapi/message/conversation': () => {
      reads++
      return {
        data: [
          {
            id: 'conv-1',
            attributes: { field_code: 'ABCDEF', field_session: '', field_state: 'concierge' },
          },
        ],
      }
    },
  })
  const get = drupal.get
  drupal.get = async (path) => {
    await gate
    return get(path)
  }
  const s = setup(drupal)
  const v = client('v')
  const both = Promise.all([
    resume(s, v, 'ABCDEF'),
    s.hub.enter(s.handler, 'assist:ABCDEF', client('c')),
  ])
  release()
  await both
  assert.equal(reads, 1)
  assert.equal(s.handler.threads.get('ABCDEF').visitor, 'v')
})

// Drupal, away until it is let back.
const awayDrupal = () => {
  const drupal = drupalStub()
  const { post } = drupal
  drupal.away = true
  drupal.post = async (path, document) => {
    if (drupal.away) throw new Error('Drupal is down')
    return post(path, document)
  }
  drupal.taken = () => drupal.writes.filter((w) => w[0] === 'POST').map((w) => w[2].data)
  return drupal
}
const say = (s, code, who, text, author = 'visitor') =>
  s.handler.message(s.hub, `assist:${code}`, who, 'turn', { author, text })
const until = async (done) => {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 2))
}

test('a conversation Drupal was away for is written when it is back, turns in order', async () => {
  const drupal = awayDrupal()
  const s = setup(drupal, { retryMs: 5 })
  const v = client('v')
  const code = await open(s, v)
  await say(s, code, v, 'One')
  await say(s, code, v, 'Two')
  assert.equal(drupal.taken().length, 0)
  drupal.away = false
  await until(() => drupal.taken().length === 3)
  const [conversation, ...chats] = drupal.taken()
  assert.equal(conversation.attributes.field_code, code)
  assert.deepEqual(
    chats.map((c) => c.attributes.field_body),
    ['One', 'Two']
  )
  assert.equal(chats[0].relationships.field_conversation.data.id, conversation.id)
})

test('a turn Drupal took without answering is not written twice', async () => {
  const drupal = drupalStub()
  const { post } = drupal
  const ids = new Set()
  let answers = true
  drupal.post = async (path, document) => {
    if (ids.has(document.data.id)) throw Object.assign(new Error('Conflict'), { status: 409 })
    ids.add(document.data.id)
    await post(path, document)
    if (!answers) throw new Error('socket hang up')
  }
  const s = setup(drupal, { retryMs: 5 })
  const v = client('v')
  const code = await open(s, v)
  answers = false
  await say(s, code, v, 'One')
  const t = s.handler.threads.get(code)
  await until(() => t.unsaved.length === 0)
  assert.equal(t.unsaved.length, 0)
  assert.equal(ids.size, 2)
})

test('threads nobody is in are let go of, the oldest first, and the ones in use stay', async () => {
  // A source that moves far enough for a code of its own each time.
  let n = 0
  const rand = () => (((n * 7 + Math.floor(n++ / 6)) % 32) + 0.5) / 32
  const s = setup(drupalStub(), { idleMax: 1, rand })
  const codes = []
  for (const id of ['a', 'b', 'c', 'd']) {
    const v = client(id)
    s.hub.sent.length = 0
    codes.push(await open(s, v))
    if (id === 'c') await s.handler.message(s.hub, `assist:${codes[2]}`, v, 'wait', {})
    if (id !== 'd') await s.hub.exit(s.handler, `assist:${codes[codes.length - 1]}`, v)
  }
  const kept = [...s.handler.threads.keys()].sort()
  assert.deepEqual(kept, [codes[1], codes[2], codes[3]].sort())
})

test('a thread Drupal does not have in full stays until it does, however long that takes', async () => {
  let n = 0
  const rand = () => (((n * 7 + Math.floor(n++ / 6)) % 32) + 0.5) / 32
  const drupal = awayDrupal()
  const s = setup(drupal, { idleMax: 0, retryMs: 0, rand })
  const codes = []
  for (const id of ['a', 'b']) {
    const v = client(id)
    s.hub.sent.length = 0
    codes.push(await open(s, v))
    await say(s, codes.at(-1), v, `From ${id}`)
    await s.hub.exit(s.handler, `assist:${codes.at(-1)}`, v)
  }
  const [first] = s.handler.threads.values()
  await until(() => first.failures > 25)
  assert.ok(first.failures > 25)
  assert.deepEqual([...s.handler.threads.keys()], codes)
  drupal.away = false
  await until(() => s.handler.threads.size === 0)
  assert.equal(s.handler.threads.size, 0)
  const bodies = drupal.taken().map((d) => d.attributes.field_body)
  assert.deepEqual(bodies.filter(Boolean).sort(), ['From a', 'From b'])
})

test('the threads Drupal does not have are held up to a number, the oldest let go of first', async () => {
  let n = 0
  const rand = () => (((n * 7 + Math.floor(n++ / 6)) % 32) + 0.5) / 32
  const s = setup(awayDrupal(), { owedMax: 1, retryMs: 5, rand })
  const codes = []
  for (const id of ['a', 'b', 'c']) {
    const v = client(id)
    s.hub.sent.length = 0
    codes.push(await open(s, v))
    if (id !== 'c') await s.hub.exit(s.handler, `assist:${codes.at(-1)}`, v)
  }
  assert.deepEqual([...s.handler.threads.keys()].sort(), [codes[1], codes[2]].sort())
})

test('a queue that fills while a turn is being written loses only turns past the latest 200', async () => {
  const drupal = awayDrupal()
  const s = setup(drupal, { retryMs: 0 })
  const v = client('v')
  const code = await open(s, v)
  const t = s.handler.threads.get(code)
  for (let i = 1; i <= 200; i++) await say(s, code, v, `Turn ${i}`)
  // Drupal is back, and holds the first turn's write until the next turn is in.
  const { post } = drupal
  let go
  drupal.post = async (path, document) => {
    if (document.data.attributes.field_body === 'Turn 1')
      await new Promise((resolve) => (go = resolve))
    return post(path, document)
  }
  drupal.away = false
  await until(() => go)
  const last = say(s, code, v, 'Turn 201')
  go()
  await last
  await until(() => t.unsaved.length === 0)
  const bodies = drupal.taken().map((d) => d.attributes.field_body)
  assert.deepEqual(
    bodies.filter(Boolean),
    Array.from({ length: 201 }, (_, i) => `Turn ${i + 1}`)
  )
})

const REF = '0c5f6a0e-3f0b-4f7e-9d55-2a4f1a1b7c11'
test('a turn comes back with the name its sender gave it', async () => {
  const s = setup(drupalStub())
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'visitor',
    text: 'Hi',
    ref: REF,
  })
  assert.equal(s.handler.threads.get(code).turns[0].ref, REF)
})

test('a thread Drupal cannot be asked about is not called ended', async () => {
  const drupal = drupalStub()
  drupal.get = async () => {
    throw new Error('Drupal is down')
  }
  const s = setup(drupal)
  await resume(s, client('v'), 'ABCDEF')
  const told = errorsTo(s.hub, 'v')
  assert.ok(told.length && told.every((m) => m === 'That conversation cannot be read right now.'))
})

test('a wait whose session is over comes back to the concierge', async () => {
  const drupal = drupalStub({
    '/jsonapi/message/conversation': {
      data: [
        {
          id: 'conv-1',
          attributes: { field_code: 'ABCDEF', field_session: 'GONE22', field_state: 'waiting' },
        },
      ],
    },
  })
  const s = setup(drupal)
  await resume(s, client('v'), 'ABCDEF')
  const thread = s.hub.sent.find((m) => m.type === 'thread').payload
  assert.equal(thread.state, 'concierge')
  assert.equal(thread.waitingSince, 0)
})

const claimed = async (s, id = 'c') => {
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const c = client(id)
  await watch(s, c)
  await s.hub.enter(s.handler, `assist:${code}`, c)
  await s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  return { v, c, code, t: s.handler.threads.get(code) }
}

test('asking for a person who is already here changes nothing', async () => {
  const s = setup()
  const { v, code, t } = await claimed(s)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  assert.equal(t.state, 'with_operator')
  assert.equal(t.operator, 'c')
})

test('a second console cannot take a claimed thread', async () => {
  const s = setup()
  const { code, t } = await claimed(s)
  const late = client('c2')
  await watch(s, late)
  await s.hub.enter(s.handler, `assist:${code}`, late)
  await s.handler.message(s.hub, `assist:${code}`, late, 'claim', { token: operatorToken })
  assert.deepEqual(errorsTo(s.hub, 'c2'), ['Sam has this thread.'])
  assert.equal(t.operator, 'c')
})

test('the end of a session takes its threads back from the operator', async () => {
  let live = true
  const s = setup(drupalStub(), {
    registry: { get: (code) => (live && code === 'SESS22' ? { code } : undefined) },
  })
  const { v, c, code, t } = await claimed(s)
  live = false
  s.hub.sent.length = 0
  await say(s, code, v, 'Still there?')
  assert.equal(t.state, 'concierge')
  assert.ok(!s.hub.sent.some((m) => m.to === 'c' && m.type === 'turn'))
  assert.ok(s.hub.sent.some((m) => m.to === 'v' && m.type === 'handback'))
  await say(s, code, c, 'Hello', 'operator')
  assert.deepEqual(errorsTo(s.hub, 'c'), ['This is not your conversation.'])
})

test('a turn has the same name after the hub forgot it, and one sent twice is one turn', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  const turn = { author: 'visitor', text: 'Hi', ref: REF }
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', turn)
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', turn)
  const chats = s.drupal.writes.filter((w) => w[1] === '/jsonapi/message/chat')
  assert.equal(chats.length, 1)
  const { id, attributes } = chats[0][2].data
  assert.equal(id, REF)
  const later = setup(
    drupalStub({
      '/jsonapi/message/conversation': {
        data: [
          {
            id: 'conv-1',
            attributes: { field_code: code, field_session: '', field_state: 'concierge' },
          },
        ],
      },
      '/jsonapi/message/chat': { data: [{ id, attributes }] },
    })
  )
  await resume(later, client('v'), code)
  const thread = later.hub.sent.find((m) => m.type === 'thread').payload
  assert.equal(thread.turns[0].ref, REF)
})

// The states Drupal was given, in order.
const statesOf = (drupal) =>
  drupal.writes
    .filter((w) => w[1].startsWith('/jsonapi/message/conversation') && w[0] !== 'GET')
    .map((w) => w[2].data.attributes.field_state)

test('a cancel during the write of the wait is what Drupal ends with, and nobody waits for it', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  const { patch } = s.drupal
  let go
  s.drupal.patch = async (path, document) => {
    if (document.data.attributes.field_state === 'waiting') await new Promise((r) => (go = r))
    return patch(path, document)
  }
  s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  await until(() => go)
  const cancelled = s.handler.message(s.hub, `assist:${code}`, v, 'cancel', {})
  await new Promise((resolve) => setImmediate(resolve))
  const told = s.hub.sent.filter((m) => m.type === 'state').map((m) => m.payload.state)
  assert.deepEqual(told, ['waiting', 'concierge'])
  go()
  await cancelled
  await until(() => statesOf(s.drupal).length === 3)
  assert.deepEqual(statesOf(s.drupal), ['concierge', 'waiting', 'concierge'])
})

test('a state Drupal did not take is written when it can be, and the thread stays until then', async () => {
  const s = setup(drupalStub(), { retryMs: 1, idleMax: 0 })
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const { patch } = s.drupal
  s.drupal.patch = async () => {
    throw new Error('Drupal is down')
  }
  await s.handler.message(s.hub, `assist:${code}`, v, 'cancel', {})
  await s.hub.exit(s.handler, `assist:${code}`, v)
  assert.ok(s.handler.threads.has(code))
  s.drupal.patch = patch
  await until(() => !s.handler.threads.has(code))
  assert.equal(statesOf(s.drupal).at(-1), 'concierge')
})

test('a conversation Drupal had from an earlier try gets the state of now', async () => {
  const drupal = drupalStub()
  const { post } = drupal
  let tries = 0
  drupal.post = async (path, document) => {
    if (path !== '/jsonapi/message/conversation') return post(path, document)
    if (++tries > 1) throw Object.assign(new Error('Conflict'), { status: 409 })
    await post(path, document)
    throw new Error('socket hang up')
  }
  const s = setup(drupal, { retryMs: 5 })
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  await until(() => statesOf(drupal).length === 2)
  assert.deepEqual(statesOf(drupal), ['concierge', 'waiting'])
})

test('a claim given up while Drupal is slow leaves the visitor with the concierge', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const c = client('c')
  await watch(s, c)
  await s.hub.enter(s.handler, `assist:${code}`, c)
  const { patch } = s.drupal
  const held = []
  s.drupal.patch = async (path, document) => {
    await new Promise((resolve) => held.push(resolve))
    return patch(path, document)
  }
  s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await until(() => held.length)
  s.hub.exit(s.handler, `assist:${code}`, c)
  while (held.length) {
    held.shift()()
    await new Promise((resolve) => setImmediate(resolve))
  }
  const told = s.hub.sent.filter((m) => m.to === 'v' && /operator|handback/.test(m.type))
  assert.deepEqual(
    told.map((m) => m.type),
    ['operator', 'handback']
  )
  assert.equal(statesOf(s.drupal).at(-1), 'concierge')
})

test('a console that signs out loses the threads it claimed, and a claim still being checked', async () => {
  let answer
  const slow = async (url, bearer) => {
    if (answer) await new Promise((resolve) => (answer = resolve))
    return accountOf(url, bearer)
  }
  const s = setup(drupalStub(), { accountOf: slow })
  const { v, c, code, t } = await claimed(s)
  await s.hub.exit(s.handler, 'assist:new', c)
  assert.equal(t.operator, null)
  s.hub.sent.length = 0
  await say(s, code, v, 'Anyone?')
  assert.ok(!s.hub.sent.some((m) => m.to === 'c' && m.type === 'turn'))
  // Signed in again, it claims, and signs out before Drupal has said who it is.
  await watch(s, c)
  answer = true
  const claim = s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await until(() => typeof answer === 'function')
  await s.hub.exit(s.handler, 'assist:new', c)
  answer()
  await claim
  assert.equal(t.operator, null)
})

test('a console that signs out while its token is checked does not follow the threads', async () => {
  const waiting = []
  const slow = async (url, bearer) => {
    await new Promise((resolve) => waiting.push(resolve))
    return accountOf(url, bearer)
  }
  const s = setup(drupalStub(), { accountOf: slow })
  const code = await open(s, client('v'))
  const c = client('c')
  const list = watch(s, c)
  await until(() => waiting.length === 1)
  await s.hub.exit(s.handler, 'assist:new', c)
  // Back in the room, with nobody signed in.
  await s.hub.enter(s.handler, 'assist:new', c)
  waiting[0]()
  await list
  assert.equal(s.handler.watchersOf('SESS22').size, 0)
  assert.ok(!s.hub.sent.some((m) => m.to === 'c' && m.type === 'threads'))
  await say(s, code, s.hub.clients.get('v'), 'Is anyone there?')
  assert.ok(!s.hub.sent.some((m) => m.to === 'c'))
})

test('a claim from before a sign-out does not count for the next one to sign in', async () => {
  let held = false
  let answer
  const slow = async (url, bearer) => {
    if (held) await new Promise((resolve) => (answer = resolve))
    return accountOf(url, bearer)
  }
  const s = setup(drupalStub(), { accountOf: slow })
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const c = client('c')
  await watch(s, c)
  await s.hub.enter(s.handler, `assist:${code}`, c)
  held = true
  const claim = s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await until(() => answer)
  held = false
  await s.hub.exit(s.handler, 'assist:new', c)
  await watch(s, c)
  answer()
  await claim
  assert.equal(s.handler.threads.get(code).operator, null)
})

test('a visitor that left before its code came does not hold the thread', async () => {
  const s = setup(drupalStub(), { idleMax: 0 })
  const v = client('v')
  await s.hub.enter(s.handler, 'assist:new', v)
  await s.handler.message(s.hub, 'assist:new', v, 'open', { session: 'SESS22' })
  assert.equal(s.handler.threads.size, 1)
  await s.hub.exit(s.handler, 'assist:new', v)
  assert.equal(s.handler.threads.size, 0)
})

test('one client opens a few conversations a minute, and no more', async () => {
  let n = 0
  const rand = () => (((n * 7 + Math.floor(n++ / 6)) % 32) + 0.5) / 32
  const s = setup(drupalStub(), { rand })
  const v = client('v')
  await s.hub.enter(s.handler, 'assist:new', v)
  for (let i = 0; i < 12; i++) await s.handler.message(s.hub, 'assist:new', v, 'open', {})
  assert.equal(s.handler.threads.size, 10)
  assert.equal(errorsTo(s.hub, 'v').length, 2)
})

test('asking for a person asks the session the shopper is in now, and an ended one says so', async () => {
  const sessions = new Set(['SESS22'])
  const s = setup(drupalStub(), {
    registry: { get: (code) => (sessions.has(code) ? { code } : undefined) },
  })
  const v = client('v')
  const code = await open(s, v)
  sessions.delete('SESS22')
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', { session: 'SESS22' })
  assert.deepEqual(errorsTo(s.hub, 'v'), ['No operator session is open for this visit.'])
  assert.equal(s.handler.threads.get(code).state, 'concierge')
  sessions.add('SESS33')
  const c = client('c')
  await watch(s, c, 'SESS33')
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', { session: 'SESS33' })
  assert.ok(s.hub.sent.some((m) => m.to === 'c' && m.type === 'assist:waiting'))
  const last = s.drupal.writes.filter((w) => w[0] === 'PATCH').at(-1)[2].data.attributes
  assert.deepEqual(last, { field_session: 'SESS33', field_state: 'waiting' })
})

test("an invitation in the shopper's address is not shown to the operator", async () => {
  const s = setup()
  const c = client('c')
  await watch(s, c)
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'turn', {
    author: 'visitor',
    text: 'Hi',
    route: '/catalogue?q=hat&join=ABCDEF&session=SESS22#top',
  })
  const { route } = s.hub.sent
    .filter((m) => m.to === 'c' && m.type === 'assist:thread')
    .at(-1).payload
  assert.equal(route, '/catalogue?q=hat')
})

test('a console hears no words of a shopper who has not asked for a person, and cannot claim the thread', async () => {
  const s = setup()
  const v = client('v')
  const code = await open(s, v)
  await say(s, code, v, 'A private question')
  const c = client('c')
  await watch(s, c)
  await say(s, code, v, 'Another one')
  const claim = () =>
    s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await s.hub.enter(s.handler, `assist:${code}`, c)
  await claim()
  assert.match(errorsTo(s.hub, 'c')[0], /has not asked for a person/)
  const heard = s.hub.sent.filter((m) => m.to === 'c')
  assert.ok(!/private|Another/.test(JSON.stringify(heard)))
  assert.equal(heard.find((m) => m.type === 'assist:thread').payload.messages, 2)
  // Asked, the whole thread comes. Taken back, a claim is too late.
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const waiting = s.hub.sent.find((m) => m.to === 'c' && m.type === 'assist:waiting').payload
  assert.deepEqual(
    waiting.turns.map((x) => x.body),
    ['A private question', 'Another one']
  )
  await s.handler.message(s.hub, `assist:${code}`, v, 'cancel', {})
  await claim()
  assert.equal(s.handler.threads.get(code).operator, null)
  assert.deepEqual(s.hub.sent.filter((m) => m.type === 'assist:thread').pop().payload.turns, [])
})

test('a cancel that comes while a claim is checked wins', async () => {
  let held = false
  let answer
  const slow = async (url, bearer) => {
    if (held) await new Promise((resolve) => (answer = resolve))
    return accountOf(url, bearer)
  }
  const s = setup(drupalStub(), { accountOf: slow })
  const v = client('v')
  const code = await open(s, v)
  await s.handler.message(s.hub, `assist:${code}`, v, 'wait', {})
  const c = client('c')
  await watch(s, c)
  await s.hub.enter(s.handler, `assist:${code}`, c)
  held = true
  const claim = s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await until(() => answer)
  await s.handler.message(s.hub, `assist:${code}`, v, 'cancel', {})
  answer()
  await claim
  assert.equal(s.handler.threads.get(code).state, 'concierge')
  assert.ok(!s.hub.sent.some((m) => m.type === 'operator'))
})

test('a console that reloads can take its thread again, and one that handed it back cannot', async () => {
  const s = setup()
  const { c, code, t } = await claimed(s)
  const claim = () =>
    s.handler.message(s.hub, `assist:${code}`, c, 'claim', { token: operatorToken })
  await s.hub.exit(s.handler, 'assist:new', c)
  assert.equal(t.operator, null)
  await watch(s, c)
  await claim()
  assert.equal(t.operator, 'c')
  await s.handler.message(s.hub, `assist:${code}`, c, 'handback', {})
  await claim()
  assert.equal(t.operator, null)
})

test('everybody together opens so many conversations a minute', async () => {
  const s = setup(drupalStub(), { rand: Math.random })
  for (let i = 0; i < 130; i++) {
    const v = client(`v${i}`)
    await s.hub.enter(s.handler, 'assist:new', v)
    await s.handler.message(s.hub, 'assist:new', v, 'open', {})
  }
  assert.equal(s.hub.sent.filter((m) => m.type === 'conversation').length, 120)
  assert.match(errorsTo(s.hub, 'v129')[0], /busy/)
})

test('a thread let go of during a write is read back after it, and writes no more', async () => {
  const drupal = drupalStub()
  const { post, get } = drupal
  const held = []
  const order = []
  drupal.post = async (path, document) => {
    await new Promise((resolve) => held.push(resolve))
    order.push(document.data.attributes.field_body || 'conversation')
    return post(path, document)
  }
  drupal.get = async (path) => {
    order.push('read')
    return get(path)
  }
  const s = setup(drupal, { owedMax: 0 })
  const v = client('v')
  await s.hub.enter(s.handler, 'assist:new', v)
  s.handler.message(s.hub, 'assist:new', v, 'open', {})
  const [code] = s.handler.threads.keys()
  await s.hub.enter(s.handler, `assist:${code}`, v)
  say(s, code, v, 'Never written')
  await s.hub.exit(s.handler, `assist:${code}`, v)
  assert.equal(s.handler.threads.size, 0)
  const back = resume(s, v, code)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(order, [])
  held.shift()()
  await back
  assert.deepEqual(order, ['conversation', 'read'])
})
