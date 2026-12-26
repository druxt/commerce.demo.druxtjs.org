/**
 * Tests for the hub's `fetch`: it carries Drupal's tokens, so it must not
 * take them anywhere but the address it was given.
 */

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const fetch = require('../../nuxt/server/fetch.js')

/** Serves `answer` on a free port until the test ends, and returns its address. */
const serve = async (t, answer) => {
  const server = createServer(answer)
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

test('a redirect is refused, so a token stays with the Drupal it is for', async (t) => {
  let leaked = false
  const elsewhere = await serve(t, (req, res) => {
    leaked = true
    res.end('{}')
  })
  const drupal = await serve(t, (req, res) => {
    res.writeHead(302, { Location: `${elsewhere}/` }).end()
  })
  await assert.rejects(fetch(drupal, { headers: { 'Commerce-Cart-Token': 'secret' } }))
  assert.equal(leaked, false)
})

test('an answer with no redirect is returned as it is', async (t) => {
  const drupal = await serve(t, (req, res) => res.end(req.headers['commerce-cart-token']))
  const answer = await fetch(drupal, { headers: { 'Commerce-Cart-Token': 'mine' } })
  assert.equal(await answer.text(), 'mine')
})
