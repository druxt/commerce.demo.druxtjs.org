/**
 * Whether a client is still on the visit to a channel that a request came
 * from. A check with Drupal takes time, and the client can leave meanwhile,
 * or leave and come back as somebody else.
 */
const visits = () => {
  // Client to channel to the number of times it left.
  const left = new WeakMap()
  const count = (client, channel) => (left.get(client) || new Map()).get(channel) || 0
  return {
    leave(client, channel) {
      if (!left.has(client)) left.set(client, new Map())
      left.get(client).set(channel, count(client, channel) + 1)
    },
    /** Call at the start of a request: the answer says if the visit goes on. */
    start(client, channel) {
      const then = count(client, channel)
      return () => count(client, channel) === then
    },
  }
}

module.exports = { visits }
