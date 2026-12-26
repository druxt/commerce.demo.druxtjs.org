/**
 * Replays what the shop's Drupal answered while mock/overlays was recorded, against the mock's Commerce preset with that
 * overlay. A new version of the preset can change what the overlay is laid over, and this says where they part.
 *
 * Run it with `npm run test:mock`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const { comparable, loadPreset } = createRequire(import.meta.url)('decoupled-drupal-mock/jest')
const at = (path) => fileURLToPath(new URL(path, import.meta.url))

const drupal = loadPreset('commerce', {
  overlays: [at('overlays/shop.json.gz')],
  // As the site was recorded: it names what it withholds.
  jsonapi: { debug: true },
})
const answers = JSON.parse(gunzipSync(readFileSync(at('overlays/oracle/shop.json.gz'))))

test('the recording has answers', () => assert.ok(answers.length > 50))

for (const { request, status, body } of answers) {
  test(request, () => {
    const answer = drupal.handle('GET', request)
    assert.equal(answer.status, status)
    // `comparable` sets aside what Drupal makes afresh on every answer.
    if (typeof body !== 'string') assert.deepEqual(comparable(answer.body), comparable(body))
  })
}
