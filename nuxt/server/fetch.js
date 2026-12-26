/**
 * `fetch`, on Node 16 as well, which has none of its own.
 *
 * What it sends to Drupal carries tokens, and none of it needs a redirect, so
 * a redirect is an error: followed, it would take the tokens to another address.
 */
module.exports = (url, options) =>
  (globalThis.fetch || require('node-fetch'))(url, { redirect: 'error', ...options })
