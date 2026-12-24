// Webpack 4 names its modules with md4, which OpenSSL 3, in Node 17 and on,
// no longer has. The names only have to be the same each time, so md5 does.
const crypto = require('crypto')
const { createHash } = crypto
crypto.createHash = (name, ...rest) => createHash(name === 'md4' ? 'md5' : name, ...rest)
