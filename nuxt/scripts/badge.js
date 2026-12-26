/**
 * Gives Nuxt's badge the address to open.
 *
 * Nuxt listens on a port of its own behind the loading page, and its badge
 * would give that one.
 *
 * @param {object} [options] - Where the demo runs, which a test replaces.
 * @param {string} [options.url] - The address to open, when it is not Nuxt's.
 */
module.exports = function BadgeModule({ url = process.env.DEMO_URL } = {}) {
  const { nuxt, options } = this
  if (options.dev && url) nuxt.hook('listen', (server, listener) => void (listener.url = url))
}
