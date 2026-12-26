/**
 * Tests for `npm run dev:mock`: the port and the host it takes, and how it
 * asks a server for a page.
 */

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'

import { fetchPage } from '../nuxt/scripts/loading.mjs'
import { backendBeside, main, plan, ready } from '../nuxt/scripts/start.mjs'

test('with nothing asked, the port and the host are the ones nuxt.config.js takes', () => {
  assert.deepEqual(plan([], {}), {
    given: ['dev'],
    rest: ['dev'],
    port: 3000,
    host: '0.0.0.0',
    front: true,
  })
  const { port, host } = plan([], { PORT: '4000', HOST: '127.0.0.1' })
  assert.equal(port, 4000)
  assert.equal(host, '127.0.0.1')
})

test('an argument wins over the environment', () => {
  const env = { PORT: '4000', HOST: '127.0.0.1' }
  const { port, host } = plan(['dev', '--port', '5000', '-H', 'localhost'], env)
  assert.equal(port, 5000)
  assert.equal(host, 'localhost')
})

test("the mock gives way to a site on the mock's own port", async () => {
  const find = async (from) => from + 2
  assert.equal((await backendBeside({}, 3000, find)).port, 3005)
  const moved = await backendBeside({}, 3005, find)
  assert.equal(moved.port, 3008)
  assert.equal(moved.url, 'http://127.0.0.1:3008')
  assert.equal((await backendBeside({ DRUXT_MOCK_PORT: '3010' }, 3010, find)).port, 3010)
  assert.equal(
    (await backendBeside({ DRUXT_BASE_URL: 'http://drupal' }, 3005, find)).url,
    'http://drupal'
  )
})

const serving = async (t, answer) => {
  const server = createServer(answer)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}/`
}

test('a page is read whole, and a redirect is an answer', async (t) => {
  const url = await serving(t, (request, response) => {
    if (request.url === '/away') response.writeHead(302, { Location: '/' })
    else response.writeHead(200, { 'X-Demo': request.headers['x-holding'] })
    response.end('page')
  })
  const page = await fetchPage(url, { headers: { 'X-Holding': 'ask' } })
  assert.equal(page.status, 200)
  assert.equal(page.headers['x-demo'], 'ask')
  assert.equal(page.body, 'page')
  assert.equal((await fetchPage(`${url}away`)).status, 302)
})

test('a server that never answers is given up on', async (t) => {
  const url = await serving(t, () => {})
  await assert.rejects(fetchPage(url, { timeout: 20 }))
})

test('the mock is ready at its first good answer, with no fetch in Node', async (t) => {
  const { fetch } = globalThis
  globalThis.fetch = undefined
  t.after(() => (globalThis.fetch = fetch))
  let asked = 0
  const url = await serving(t, (request, response) => {
    response.writeHead(++asked < 3 ? 503 : 200)
    response.end()
  })
  await ready({ url, attempts: 5, wait: 1 })
  assert.equal(asked, 3)
})

test('a second launch finds the demo whose mock gave way to it', async () => {
  const asked = []
  const running = async ({ url, site }) => {
    asked.push([url, site])
    return true
  }
  const said = []
  const parts = {
    running,
    log: (line) => said.push(line),
    spare: () => assert.fail('no port is needed'),
  }
  await main([], { ...parts, env: { PORT: '3005' } })
  await main([], { ...parts, env: {} })
  const [moved, usual] = asked
  // The moved mock's port is not known, so the site answers for both.
  assert.equal(moved[0], moved[1])
  assert.match(usual[0], /:3005\/jsonapi$/)
  assert.equal(said.length, 2)
  assert.match(said[0], /already running/)
})

/** Starts the demo with nothing really run, and says what it was started with. */
const started = async (env) => {
  const seen = {}
  await main([], {
    env,
    log: () => {},
    running: async ({ name }) => {
      seen.asked = name
      return false
    },
    spare: async (port) => port,
    hold: async ({ name }) => {
      seen.held = name
      return null
    },
    ready: async () => {},
    together: () => ({ add: () => {} }),
    command: (name) => [name, []],
    run: (name, args, extra) => {
      if (name === 'nuxt') seen.nuxt = extra
    },
  })
  return seen
}
const DRUPAL = { DRUXT_BASE_URL: 'http://drupal' }

test('the shop is told whether its Drupal is recorded', async () => {
  assert.equal((await started({})).nuxt.DRUPAL_RECORDED, 'true')
  assert.equal((await started(DRUPAL)).nuxt.DRUPAL_RECORDED, '')
})

test('a shop on a real Drupal is not taken for the mock when the mock is asked for', async () => {
  const mock = await started({})
  assert.equal(mock.held, mock.asked)
  assert.notEqual((await started(DRUPAL)).held, mock.asked)
})
