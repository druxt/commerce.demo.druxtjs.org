#!/usr/bin/env bash
# Records mock/overlays/shop.json.gz: what this shop's Drupal answers differently from Commerce Kickstart as it
# installs, which is what the mock's Commerce preset holds.
#
# Usage: nuxt/mock/record.sh <decoupled-drupal-mock checkout> <site directory> <port>
#
# The checkout is https://github.com/Decipher/decoupled-drupal-mock at the version nuxt/package.json installs, with
# `yarn install` and `yarn workspace decoupled-drupal-mock build` run in it. Its own script installs the preset's site,
# and this one makes the shop's changes there: the core patch, the landing page, and the site's name and slogan. Set
# DECOUPLED_DRUPAL_MOCK_CLIENT_SECRET to any secret, which the recording reads the site with.
set -euo pipefail

mock=$(cd "${1:?decoupled-drupal-mock checkout}" && pwd)
site=${2:?site directory}
port=${3:?port}
shop=$(cd "$(dirname "$0")/../.." && pwd)

"$mock/presets/commerce/site.sh" "$site" "$port"
site=$(cd "$site" && pwd -P)
# The site is only needed for this recording: stop its server however the script ends.
trap 'kill "$(cat "$site/server.pid")" 2> /dev/null || true' EXIT

(
  cd "$site"
  # The patch lets JSON:API serve a page's Layout Builder layout.
  patch=2942975-layout-builder-jsonapi-drupal11.patch
  cp "$shop/drupal/patches/$patch" patches/
  composer config --json --merge extra.patches '{"drupal/core": {"#2942975 Expose Layout Builder data to REST and JSON:API": "patches/'"$patch"'"}}'
  patch --quiet -p1 -d web < "patches/$patch"

  drush() { php -d memory_limit=-1 bin/drush.php "$@"; }
  drush config:set --yes system.site name 'Druxt Store'
  drush config:set --yes system.site slogan 'Drupal Commerce Kickstart, served by Nuxt via Druxt'
  drush cache:rebuild
  drush php:script "$shop/drupal/.devtools/landing-page.php"
  drush php:script "$shop/drupal/.devtools/brand-split.php"
  drush cache:rebuild
)

# The preset's own configuration, recorded beside the site.
node -e '
  const [config, out] = process.argv.slice(1)
  const { oracleOut, ...options } = require(config)
  console.log(JSON.stringify({ ...options, out }, null, 2))
' "$mock/presets/commerce/build.json" "$site/build" > "$site/build.json"
cd "$mock"
DECOUPLED_DRUPAL_MOCK_BASE_URL="http://127.0.0.1:$port" DECOUPLED_DRUPAL_MOCK_SITE="$site" yarn crawl "$site/build.json"
yarn overlay presets/commerce/dump "$site/build" shop "$shop/nuxt/mock/overlays"
