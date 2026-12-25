const { createRequire } = require('module')

/**
 * Nuxt's badge, and the check it makes before it shows it: nothing but a plain
 * line in CI. Both are Nuxt's own files, found from the installed `nuxt`.
 *
 * @param {string} [from] - The file to find `nuxt` from.
 * @returns {{ showBanner: Function, env: { isMinimal: boolean } }} The two.
 */
const nuxtCli = (from = __filename) => {
  const fromNuxt = createRequire(createRequire(from).resolve('nuxt/package.json'))
  const fromCli = createRequire(fromNuxt.resolve('@nuxt/cli/package.json'))
  return { ...fromCli('./dist/cli-banner.js'), env: fromCli('std-env') }
}

/**
 * Nuxt's own badge, with the address to open and on StackBlitz too.
 *
 * Nuxt listens on a port of its own behind the loading page, and its badge
 * would give that one. On StackBlitz scripts/start.mjs has Nuxt log as it does
 * in CI, where Nuxt leaves the badge out, so it is shown here once the site is
 * built.
 *
 * @param {object} [options] - Where the demo runs, which a test replaces.
 * @param {string} [options.url] - The address to open, when it is not Nuxt's.
 * @param {boolean} [options.webcontainer] - Whether this is StackBlitz.
 * @param {Function} [options.cli] - Finds Nuxt's badge.
 */
module.exports = function BadgeModule({
  url = process.env.DEMO_URL,
  webcontainer = Boolean(process.versions.webcontainer),
  cli = nuxtCli,
} = {}) {
  const { nuxt, options } = this
  if (!options.dev) return
  if (url) nuxt.hook('listen', (server, listener) => void (listener.url = url))
  if (!webcontainer) return
  nuxt.hook('build:done', () => {
    try {
      const { showBanner, env } = cli()
      const { isMinimal } = env
      env.isMinimal = false
      try {
        showBanner(nuxt, false)
      } finally {
        env.isMinimal = isMinimal
      }
    } catch {
      // The site runs without it.
    }
  })
}
module.exports.nuxtCli = nuxtCli
