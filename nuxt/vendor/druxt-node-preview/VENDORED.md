# Vendored: @druxt-contrib/node-preview

A built copy of the module, carried here until it is published, when the
package replaces this directory.

| | |
| --- | --- |
| Commit | `d851d16` (branch `feature/1-preview-layouts`) |
| Built with | `npm ci && npm run build`, the `dist` committed past the site's `dist` ignore |
| Changed | `templates/plugin.js` requests a preview only from this site or its Drupal. With `templates/DruxtNodePreviewPage.vue`, an answer that comes after the editor has left is dropped, another fragment loads its own preview, and one that cannot be read shows an error |
