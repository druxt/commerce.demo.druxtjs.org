/**
 * Whether a request's address is one `new URL` reads. A client may send one
 * that is not, such as `//`, and an error thrown on it ends the server.
 *
 * @param {string} url - The address as it was sent.
 * @returns {boolean} False for an address to refuse.
 */
const isReadable = (url) => {
  try {
    return Boolean(new URL(url, 'http://localhost'))
  } catch (e) {
    return false
  }
}

module.exports = { isReadable }
