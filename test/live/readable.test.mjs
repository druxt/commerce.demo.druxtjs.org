import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { isReadable } = require('../../nuxt/server/readable')

test('an address that is no URL is told from one that is', () => {
  for (const url of ['/', '/shop', '/shop?page=1', '//example.com/shop', '/%'])
    assert.equal(isReadable(url), true, url)
  for (const url of ['//', '//?a', 'http://', '//[']) assert.equal(isReadable(url), false, url)
})
