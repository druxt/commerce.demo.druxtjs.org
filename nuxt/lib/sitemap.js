/**
 * Builders for `/sitemap.xml`, from the routes a generate run wrote, and
 * `/robots.txt`.
 *
 * Pure and side-effect free, so they can be tested without a build.
 */

/** The site's own pages worth listing: the home, then the listings. */
const PAGES = { '/': 1.0, '/catalogue': 0.6, '/blog': 0.6 }

/** A product or a post, at whatever path Drupal gives it. */
const CONTENT_PRIORITY = 0.8

const escapeXml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

const trimmed = (path) => String(path).replace(/\/+$/, '') || '/'

/**
 * Each public page's path once, without a trailing slash, with its priority.
 * Anything else the run wrote is one visitor's cart, checkout or order, a
 * preview or a redirect, and stays out.
 *
 * @param {Iterable<string>} routes - The generated route paths.
 * @param {Array<{path: string}>} docs - Documents from readContent().
 * @returns {Array<[string, number]>} The paths, sorted, with their priorities.
 */
const publicPages = (routes, docs) => {
  const content = new Set(docs.map((doc) => trimmed(doc.path)))
  const pages = new Map()
  for (const route of routes) {
    const path = trimmed(route)
    const priority = PAGES[path] || (content.has(path) && CONTENT_PRIORITY)
    if (priority) pages.set(path, priority)
  }
  return [...pages].sort(([a], [b]) => (a < b ? -1 : 1))
}

// No <lastmod>: a generate run rewrites every page, so the file time is the build time.
const urlEntry = (origin, [path, priority]) =>
  [
    '  <url>',
    '    <loc>' + escapeXml(origin + path) + '</loc>',
    '    <changefreq>weekly</changefreq>',
    '    <priority>' + priority.toFixed(1) + '</priority>',
    '  </url>',
  ].join('\n')

/**
 * Render `/sitemap.xml`.
 *
 * @param {Iterable<string>} routes - The generated route paths.
 * @param {object} options - { origin, docs }, the documents from readContent().
 * @returns {string} The complete file, ending in a newline.
 */
function buildSitemap(routes, { origin, docs = [] }) {
  return (
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...publicPages(routes, docs).map((page) => urlEntry(origin, page)),
      '</urlset>',
    ].join('\n') + '\n'
  )
}

/**
 * Render `/robots.txt`: the store is demonstration content and meant to be
 * indexed. Build assets, one visitor's cart and order, and Drupal's own
 * paths on this origin are the exceptions.
 */
function buildRobots({ origin }) {
  return (
    [
      'User-agent: *',
      'Allow: /',
      '',
      'Disallow: /_nuxt/',
      'Disallow: /cart',
      'Disallow: /checkout',
      'Disallow: /order/',
      'Disallow: /druxt/',
      'Disallow: /jsonapi/',
      'Disallow: /router/',
      '',
      'Sitemap: ' + origin + '/sitemap.xml',
    ].join('\n') + '\n'
  )
}

module.exports = { buildSitemap, buildRobots }
