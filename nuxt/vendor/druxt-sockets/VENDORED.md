# Vendored: @druxt-contrib/sockets

A built copy of the module, carried until it is published. Its server has two fixes from the module's own branches: it survives a malformed or reset socket request, and gives a refused one's place in the limit per address back.

| | |
| --- | --- |
| Source | The module's `feature/sockets` branch, with `name`, `describe` and `rolesClaim` |
| Changed | `dist/runtime/client.js` opens the socket on the `origin` option or the public runtime config's `socketsOrigin` when one is set, the same change the Umami demo carries, so production's socket can go around a CDN that drops WebSockets |
