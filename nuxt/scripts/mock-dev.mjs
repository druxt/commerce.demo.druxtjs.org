// Starts the Commerce mock, waits for it, then runs `nuxt dev` against it:
// the whole shop with no Drupal. Stops both when either ends.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.PORT) || 3000
const mockPort = Number(process.env.DRUXT_MOCK_PORT) || 3005
const drupal = `http://127.0.0.1:${mockPort}`

// StackBlitz previews the first port to open. This is the shop's, held until
// Nuxt takes it, so the preview is never the mock's.
const holding = createServer((req, res) => {
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '3' })
  res.end('<!doctype html><meta http-equiv="refresh" content="3"><title>Starting</title><p style="font:18px system-ui;margin:20vh auto;text-align:center">Starting the shop. The first build takes a minute or two.</p>')
})
await new Promise((done) => holding.listen(port, '0.0.0.0', done))

const children = []
const stop = (code) => {
  for (const child of children) child.kill()
  process.exit(code)
}
const run = (args, env) => {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
  child.on('exit', (code) => stop(code ?? 1))
  children.push(child)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0))

console.log('Starting the Commerce mock...')
run(['node_modules/decoupled-drupal-mock/dist/cli.js', 'serve', 'commerce', '--port', String(mockPort), '--host', '127.0.0.1', '--quiet', '--extension', 'mock/extension.mjs'])
for (let tries = 0; ; tries++) {
  const up = await fetch(`${drupal}/jsonapi`).then((res) => res.ok, () => false)
  if (up) break
  if (tries > 240) {
    console.error(`The mock did not answer at ${drupal}.`)
    stop(1)
  }
  await new Promise((done) => setTimeout(done, 500))
}

console.log('Starting the shop...')
await new Promise((done) => {
  holding.close(done)
  holding.closeAllConnections?.()
})
run(['--require', './scripts/md4.cjs', 'node_modules/nuxt/bin/nuxt.js', 'dev'], { BASE_URL: drupal, PORT: String(port) })
