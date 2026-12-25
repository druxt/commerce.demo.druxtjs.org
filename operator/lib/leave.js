/**
 * Leave rooms once a socket that is down is back. The hub keeps a socket's
 * rooms while it reconnects, so the rooms would still be this console's.
 * A room this console joined again meanwhile is joined anew after it is left.
 *
 * @param {object} sockets - The live connection.
 * @param {string[]} channels - The rooms.
 * @param {(channel: string) => boolean} held - Whether the console is in a room again.
 */
export const leaveWhenBack = (sockets, channels, held) => {
  const off = sockets.on('hello', () => {
    off()
    channels.forEach((channel) => {
      sockets.send('leave', channel)
      if (held(channel)) sockets.send('join', channel, { activity: '' })
    })
  })
}
