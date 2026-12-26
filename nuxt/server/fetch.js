/** `fetch`, on Node 16 as well, which has none of its own. */
module.exports = (...request) => (globalThis.fetch || require('node-fetch'))(...request)
