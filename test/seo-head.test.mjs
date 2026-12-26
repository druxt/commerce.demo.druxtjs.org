/**
 * Tests for a page's head, from nuxt/utils/seo.js.
 */

import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve: (specifier, context, next) =>
    next(
      specifier === '~/lib/site' ? new URL('../nuxt/lib/site.js', import.meta.url).href : specifier,
      context
    ),
})
const { clampDescription, seoHead } = await import('../nuxt/utils/seo.js')

test('text that looks like a tag stays in the description', () => {
  const description = clampDescription('<p>Fits sizes &lt;M&gt; and up.</p>')
  assert.equal(description, 'Fits sizes <M> and up.')
  const { meta } = seoHead({ origin: 'https://shop.example', path: '/', description })
  for (const hid of ['description', 'og:description', 'twitter:description']) {
    assert.equal(meta.find((m) => m.hid === hid).content, description)
  }
})
