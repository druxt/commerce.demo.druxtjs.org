// Starts the mock's Commerce preset, waits for it to answer, then starts the
// Nuxt dev server: Druxt reads Drupal's schemas as it starts. Stops both when
// either exits. With DRUXT_BASE_URL set, the shop reads that Drupal and no
// mock starts. A loading page answers on the shop's port until Nuxt has
// something to show. The work is in start.mjs.
import { main } from './start.mjs'

await main(process.argv.slice(2))
