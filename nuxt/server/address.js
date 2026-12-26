/**
 * The address a visitor is counted by, for the limit on live sockets.
 *
 * Lagoon's router adds the address it saw at the end of X-Forwarded-For, and
 * anything before that is the client's to write. The header is read as
 * Lagoon's own nginx image reads it: only from a peer on a private network,
 * from the end, past the hops inside the network, to the first address that
 * is not one of them.
 */

/**
 * Whether an address is on a private network, where a router in front is: the
 * private, shared, loopback and link-local ranges, in either version of IP.
 */
const isPrivate = (address) => {
  const a = String(address || '').toLowerCase().replace(/^::ffff:/, '')
  if (a.includes(':')) return a === '::1' || /^f[cd]|^fe[89ab]/.test(a)
  const [first, second] = a.split('.').map(Number)
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127)
  )
}

/**
 * A reader of a request's address. `proxied` is whether a router in front adds
 * the address it saw, as Lagoon's does. With none, the whole header is the
 * client's, so the socket's address counts. So it does for a peer on a public
 * address, which did not come through the router.
 */
const visitorAddress =
  ({ proxied = Boolean(process.env.LAGOON_ROUTE) } = {}) =>
  (req) => {
    const peer = String(req.socket?.remoteAddress || '')
    if (!proxied || !isPrivate(peer)) return peer
    const hops = String(req.headers?.['x-forwarded-for'] || '')
      .split(',')
      .map((hop) => hop.trim())
      .filter(Boolean)
      .reverse()
    return hops.find((hop) => !isPrivate(hop)) || hops[0] || peer
  }

module.exports = { visitorAddress }
