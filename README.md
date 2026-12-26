# Druxt example: Commerce

[![CI](https://github.com/druxt/druxt-example-commerce/actions/workflows/ci.yml/badge.svg?branch=1.0.x)](https://github.com/druxt/druxt-example-commerce/actions/workflows/ci.yml)
[![License: MIT and GPL-2.0-or-later](https://img.shields.io/badge/license-MIT%20and%20GPL--2.0--or--later-blue.svg)](#license)

[Commerce Kickstart](https://www.centarro.io/commerce-kickstart), Centarro's Drupal Commerce distribution, built with [Druxt](https://druxtjs.org) and [UnoCSS](https://unocss.dev). Browse the catalogue, fill a cart, check out, and share the cart with someone on another phone.

[![The shop's front page, with its welcome banner above the new products](docs/poster-wide.webp)](https://stackblitz.com/github/druxt/druxt-example-commerce/tree/1.0.x)

## Try it

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz_small.svg)](https://stackblitz.com/github/druxt/druxt-example-commerce/tree/1.0.x)

Or on your own machine, with Node 16 or newer:

```bash
git clone https://github.com/druxt/druxt-example-commerce.git
cd druxt-example-commerce/nuxt
npm install
npm run dev:mock
```

Open <http://localhost:3000>. You don't need Drupal: the shop runs on [recorded responses](https://github.com/Decipher/decoupled-drupal-mock). The cart and the checkout work, no money moves, and orders go when you stop it.

| Catalogue                                                                                       | Shop together                                                                  | Blog                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| ![The catalogue: products in a grid beside filters for category and price](docs/catalogue.webp) | ![A shared cart, with an item someone else has just added](docs/together.webp) | ![The blog, with its newest post across the top](docs/blog.webp) |

## What it shows

- A catalogue, product pages, a cart and a checkout, on Drupal Commerce
- A front page an editor lays out in Drupal's Layout Builder
- A blog, through Druxt Entity and Druxt Views
- Shop together: one cart on several screens, updated live

## How it works

Druxt draws each part of a page with the Vue component that matches its name in Drupal:

| In Drupal                    | In `nuxt/components/druxt/`                  |
| ---------------------------- | -------------------------------------------- |
| A product on its own page    | `entity/product/physical/Full.vue`           |
| A blog post                  | `entity/node/article/Default.vue`            |
| The blog's list of posts     | `view/BlogBlogPage.vue`                      |
| The front page's banner      | `layout-builder/InlineBlockCklbHero.vue`     |
| The front page's product row | `layout-builder/InlineBlockCklbProducts.vue` |

Change the file and every use of it changes. The catalogue, cart, checkout and order pages are the shop's own, in `nuxt/pages/`.

## Use a real Drupal

The backend is in `drupal/`. It needs [Node 16](.nvmrc), PHP 8.3 or newer with SQLite, and Composer. At the root of the repository:

```bash
npm install
npm run dev
```

The first command also installs Drupal, with Commerce Kickstart and its demo products. `npm run login` prints a link that signs you in.

Or open the whole shop, backend included, in a dev container:

[![Open in DevPod!](https://devpod.sh/assets/open-in-devpod.svg)](https://devpod.sh/open#https://github.com/druxt/druxt-example-commerce)

[Local development](docs/development.md) has the other commands, and what to do on Windows.

## Good to know

These need a real Drupal:

- Signing in, editing and previews
- The [operator console](operator/README.md), a second app for whoever runs a demo
- Moving an order past its checkout

The recorded Drupal takes port 3005. Set `DRUXT_MOCK_PORT` to move it.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup and code checks. Questions are welcome on the [Druxt Discord](https://discord.druxtjs.org).

## License

[MIT](LICENSE), except:

- `drupal/` is [GPL-2.0-or-later](drupal/LICENSE), as Drupal is.
- The recording in `nuxt/mock/overlays/` and the photos in the `docs/` screenshots come from Commerce Kickstart's demo content, which is GPL-2.0-or-later.
