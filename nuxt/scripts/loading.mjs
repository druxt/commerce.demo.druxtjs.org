// The page the preview shows until Nuxt has something to show. StackBlitz
// previews the first port a project opens, and loads it again when the port
// closes and opens, so this server takes the site's port first and keeps it:
// it answers with the loading page while the mock and Nuxt start, and passes
// every request to Nuxt, on a port of its own, from then on.
import { readFileSync } from 'node:fs'
import { createServer, request as ask } from 'node:http'
import { connect } from 'node:net'

const logo = readFileSync(new URL('../static/druxt.svg', import.meta.url))

/** The Druxt logo as an address a page can show with no request. */
export const image = `data:image/svg+xml;base64,${logo.toString('base64')}`

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Starting the demo</title>
<style>
body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; background: #fff; color: #5e6b7a; font: 16px/1.5 system-ui, sans-serif; }
img { width: 220px; height: 166px; }
</style>
</head>
<body>
<img src="${image}" alt="Druxt">
<p></p>
<script>
// Asks this server whether Nuxt is ready, then loads the page. Until then the
// answer carries the line to show. A failed request changes nothing: the page
// stays.
setInterval(async () => {
  try {
    const response = await fetch(location.href, {
      cache: 'no-store',
      headers: { 'X-Holding': 'ask' },
    })
    const line = response.headers.get('x-holding')
    if (line === null) location.reload()
    else document.querySelector('p').textContent = decodeURIComponent(line)
  } catch {}
}, 500)
</script>
</body>
</html>
`

/**
 * Whether a page from Nuxt is worth showing: the site itself, or Nuxt's
 * loading screen once its build has progress or an error to report. Before
 * that the loading screen is an empty page.
 *
 * @param {string} html - The page Nuxt answered with.
 * @returns {boolean} True when the page has something to show.
 */
export const worthShowing = (html) =>
  html.includes('window.__NUXT__') ||
  (html.includes('nuxt_loading_screen') &&
    (!html.includes('"states":[]') ||
      html.includes('"hasErrors":true') ||
      html.includes('"error":{')))

/**
 * The address to open for a host and a port. One that listens on every
 * address opens as localhost, and an IPv6 address goes in brackets.
 *
 * @param {{ host: string, port: number }} site - Where the site is.
 * @returns {string} The address.
 */
export const address = ({ host, port }) => {
  const name = /^(0\.0\.0\.0|::)$/.test(host) ? 'localhost' : host
  return `http://${name.includes(':') ? `[${name}]` : name}:${port}/`
}

/**
 * Asks a server on this machine for a page. Node 16, which .nvmrc names, has
 * no `fetch`. A redirect is an answer, and is not followed.
 *
 * @param {string} url - The address, which is an http one.
 * @param {object} [options] - How to ask.
 * @param {Record<string, string>} [options.headers] - Headers to send.
 * @param {number} [options.timeout] - Milliseconds to wait for the whole answer.
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, body: string }>}
 *   The answer. It rejects when there is none in time.
 */
export const fetchPage = (url, { headers = {}, timeout = 10000 } = {}) =>
  new Promise((resolve, reject) => {
    const request = ask(url, { headers, signal: AbortSignal.timeout(timeout) }, (answer) => {
      let body = ''
      answer.setEncoding('utf8')
      answer.on('data', (chunk) => (body += chunk))
      answer.on('error', reject)
      answer.on('end', () => resolve({ status: answer.statusCode, headers: answer.headers, body }))
    })
    request.on('error', reject)
    request.end()
  })

/**
 * Finds a port on this machine that nothing is listening on.
 *
 * @param {number} from - The first port to try.
 * @param {number[]} [taken] - Ports to pass over, as they are spoken for.
 * @returns {Promise<number|null>} The port, or null when none of the next twenty can be used.
 */
export const spare = async (from, taken = []) => {
  const free = (port) =>
    new Promise((resolve) => {
      const probe = createServer()
      probe.once('error', () => resolve(false))
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
    })
  for (let port = from; port < Math.min(from + 20, 65536); port++) {
    if (!taken.includes(port) && (await free(port))) return port
  }
  return null
}

/**
 * Serves the loading page on a port, for every path, until Nuxt has
 * something to show on its own port, and passes every request to Nuxt from
 * then on.
 *
 * @param {object} site - Where the site is.
 * @param {number} site.port - The port to hold, which the preview shows.
 * @param {string} site.host - The host to listen on, as Nuxt was given it.
 * @param {number} site.inner - The port Nuxt listens on, on this machine.
 * @param {string} [site.name] - The demo's name, which tells it from another
 *   that has the port.
 * @param {number} [site.patience] - How long, in ms, Nuxt has to answer at all
 *   before the terminal says that it has not.
 * @returns {Promise<{ say: (text: string) => void, watch: () => void, close: () => void }>}
 *   `say` sets the line under the logo, `watch` starts asking Nuxt for a
 *   page worth showing, and `close` gives the port back.
 */
export const hold = ({ port, host, inner, name = '', patience = 120000 }) =>
  new Promise((resolve, reject) => {
    const nuxt = { host: '127.0.0.1', port: inner }
    let line = 'Starting the mock Drupal...'
    let live = false
    const server = createServer((request, response) => {
      // The loading page's question is answered here. Passed on, each one
      // would have Nuxt render the page again, two a second, and in a browser
      // the first render takes longer than that: they pile up for good.
      if (request.headers['x-holding'] === 'ask') {
        response.writeHead(204, {
          'Cache-Control': 'no-store',
          'X-Demo': name,
          ...(live ? {} : { 'X-Holding': encodeURIComponent(line) }),
        })
        return response.end()
      }
      if (!live) {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Holding': encodeURIComponent(line),
        })
        return response.end(page.replace('<p></p>', `<p>${line}</p>`))
      }
      const upstream = ask(
        { ...nuxt, method: request.method, path: request.url, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode, answer.headers)
          answer.pipe(response)
          // An answer cut short ends here too, so the browser sees it fail.
          answer.on('error', () => response.destroy())
          answer.on('close', () => answer.complete || response.destroy())
        }
      )
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502)
        response.end()
      })
      response.on('close', () => upstream.destroy())
      request.pipe(upstream)
    })
    // A connection that changes protocol, as a WebSocket does, goes to Nuxt
    // byte for byte.
    server.on('upgrade', (request, socket, head) => {
      if (!live) return socket.destroy()
      const upstream = connect(nuxt, () => {
        const headers = Object.entries(request.headers).map(
          ([name, value]) => `${name}: ${value}\r\n`
        )
        upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${headers.join('')}\r\n`)
        upstream.write(head)
        upstream.pipe(socket).pipe(upstream)
      })
      upstream.on('error', () => socket.destroy())
      socket.on('error', () => upstream.destroy())
    })
    let timer
    let late
    const watch = () => {
      // Nuxt takes another port when something else takes this one first, and
      // then nothing would say why the page stays.
      late = setTimeout(() => {
        console.warn(
          `Nuxt has not answered on port ${inner} yet. If it names another port above, stop the demo and start it again.`
        )
      }, patience)
      // One request at a time, as each has Nuxt render the page. One that has
      // no answer in a minute is given up on, and the next goes out.
      let asking = false
      timer = setInterval(async () => {
        if (asking) return
        asking = true
        try {
          const { body: html } = await fetchPage(`http://${nuxt.host}:${nuxt.port}/`, {
            timeout: 60000,
          })
          // Another server on the port is no answer from Nuxt.
          if (/__NUXT__|nuxt_loading_screen/.test(html)) clearTimeout(late)
          if (live || !worthShowing(html)) return
          live = true
          clearInterval(timer)
          console.log(`The demo is at ${address({ host, port })}`)
        } catch {
        } finally {
          asking = false
        }
      }, 250)
    }
    const close = () => {
      clearInterval(timer)
      clearTimeout(late)
      server.close()
      // From Node 18.
      server.closeAllConnections?.()
    }
    server.once('error', reject)
    server.listen(port, host, () => resolve({ say: (text) => (line = text), watch, close }))
  })
