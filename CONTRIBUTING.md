# Contributing

This repository is Druxt's Commerce example, a Commerce Kickstart shop with a Druxt frontend.

## Repositories

| Change                                      | Where it goes                                                                       |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| A Druxt Nuxt module                         | [druxt/druxt.js](https://github.com/druxt/druxt.js)                                 |
| The Druxt Drupal module                     | [drupal.org/project/druxt](https://www.drupal.org/project/druxt)                    |
| What Commerce Kickstart answers in the mock | [Decipher/decoupled-drupal-mock](https://github.com/Decipher/decoupled-drupal-mock) |
| The shop, its backend or its hosting        | This repository                                                                     |

[Local development](docs/development.md) covers the setup.

## Before you push

These checks need Node 22.18 or newer. The shop itself runs on Node 16.

| Command                | What it checks                                               |
| ---------------------- | ------------------------------------------------------------ |
| `npm run lint:js`      | ESLint, over the scripts, the tests and the console's server |
| `npm run lint:format`  | Prettier. `npm run lint:format:fix` rewrites                 |
| `npm run lint:md`      | markdownlint                                                 |
| `npm run lint:cspell`  | Spelling. New words go in `.cspell-project-words.txt`        |
| `npm run lint:knip`    | Dependencies that are unused, or used and not declared       |
| `npm run lint:private` | Private hosts in tracked files                               |
| `npm run test:scripts` | The unit tests                                               |

The pipeline also builds the shop from a clean install and runs it in a browser.

## The recorded Drupal

`npm run dev:mock` in `nuxt/` serves three things together:

| Part                                                                                                             | What it answers                                                                                |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`decoupled-drupal-mock-commerce`](https://github.com/Decipher/decoupled-drupal-mock/tree/HEAD/presets/commerce) | Commerce Kickstart as it installs                                                              |
| [`nuxt/mock/overlays/`](nuxt/mock/overlays)                                                                      | The landing page's layout and text, and the shop's name, as this repository's Drupal sets them |
| [`nuxt/mock/extension.mjs`](nuxt/mock/extension.mjs)                                                             | The cart, the checkout and the blog's later pages                                              |

`npm run test:mock` in `nuxt/` replays the recording against the first two. Run [`nuxt/mock/record.sh`](nuxt/mock/record.sh) to record the overlay again, after a change to the landing page in `drupal/.devtools/` or a new version of the preset.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org), and the same for pull request titles. Pull requests are squashed, so the title becomes the commit.
