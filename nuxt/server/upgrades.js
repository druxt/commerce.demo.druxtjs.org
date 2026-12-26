/**
 * Close a socket request for any path but the live one.
 *
 * The sockets package leaves other paths alone, for another listener to take.
 * This server has no other, and Node never closes such a connection by itself.
 */
const closeOthers = (server, path) =>
  server.on('upgrade', (req, socket) => {
    if (req.url.split('?')[0] !== path) socket.destroy()
  })

module.exports = { closeOthers }
