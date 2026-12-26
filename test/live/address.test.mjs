import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { visitorAddress } = require('../../nuxt/server/address')

const ROUTER = '10.0.0.9'
const from = (peer, forwarded) => ({
  headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  socket: { remoteAddress: peer },
})
const proxied = visitorAddress({ proxied: true })

test('behind the router, a visitor is the address the router saw, whatever they wrote before it', () => {
  assert.equal(proxied(from(ROUTER, '3.3.3.3')), '3.3.3.3')
  assert.equal(proxied(from(ROUTER, '9.9.9.1, 3.3.3.3')), '3.3.3.3')
  assert.equal(proxied(from(ROUTER, '9.9.9.2,3.3.3.3')), '3.3.3.3')
  assert.equal(proxied(from('::ffff:10.0.0.9', '9.9.9.3, 2001:db8::7')), '2001:db8::7')
})

test('hops inside the network are skipped, so they do not make every visitor one', () => {
  assert.equal(proxied(from(ROUTER, '3.3.3.3, 10.1.2.3')), '3.3.3.3')
  assert.equal(
    proxied(from(ROUTER, '9.9.9.1, 4.4.4.4, 172.20.0.1, 100.64.0.2, fd00::1')),
    '4.4.4.4'
  )
})

test('a chain with no public address counts by its last hop, and no chain by the socket', () => {
  assert.equal(proxied(from(ROUTER, '192.168.1.5, 10.1.2.3')), '10.1.2.3')
  assert.equal(proxied(from(ROUTER)), ROUTER)
  assert.equal(proxied(from(ROUTER, ' , ')), ROUTER)
  assert.equal(proxied({ headers: {} }), '')
})

test('a peer on a public address did not come through the router, so its header is ignored', () => {
  assert.equal(proxied(from('8.8.8.8', '7.7.7.1')), '8.8.8.8')
  assert.equal(proxied(from('2001:db8::1', '7.7.7.1')), '2001:db8::1')
})

test('with no router in front, the header is ignored', () => {
  const direct = visitorAddress({ proxied: false })
  assert.equal(direct(from(ROUTER, '7.7.7.1')), ROUTER)
  assert.equal(direct(from('127.0.0.1', '7.7.7.1')), '127.0.0.1')
})
