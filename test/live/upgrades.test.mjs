import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { test } from 'node:test'

const { closeOthers } = createRequire(import.meta.url)('../../nuxt/server/upgrades')

test('a socket request for any path but the live one is closed', async () => {
  const server = createServer()
  closeOthers(server, '/_live')
  server.on('upgrade', (req, socket) => {
    if (req.url.startsWith('/_live')) socket.end('live')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const upgrade = (path) =>
    new Promise((resolve, reject) => {
      let answer = ''
      const socket = connect(port, '127.0.0.1')
      socket.on('data', (data) => (answer += data))
      socket.on('error', reject)
      socket.on('close', () => resolve(answer))
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`
      )
    })
  assert.equal(await upgrade('/elsewhere'), '')
  assert.equal(await upgrade('//'), '')
  assert.equal(await upgrade('/_live?resume=1'), 'live')
  await new Promise((resolve) => server.close(resolve))
})
