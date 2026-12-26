# Local development

The shop with a real Drupal behind it. To run it without one, see the [README](../README.md#try-it).

## Set up

You need [Node 16](../.nvmrc), PHP 8.3 or newer with the `pdo_sqlite` extension, and Composer. `nvm use` or `mise install` gets the pinned versions.

```bash
git clone https://github.com/druxt/druxt-example-commerce.git
cd druxt-example-commerce
npm install
npm run dev
```

`npm install` sets everything up: the frontend, Composer's packages, and Drupal 11 on SQLite with Commerce Kickstart 5 and its demo content. With no PHP or Composer it installs the frontend only. Run `npm run setup` once you have them.

| Port   | Service                                       |
| ------ | --------------------------------------------- |
| `3000` | The shop, or the next free port up to `3009`  |
| `3001` | The [operator console](../operator/README.md) |
| `8888` | Drupal                                        |

To choose the shop's port, set `PORT`. If that port is busy, the command stops.

## Commands

Run these at the root of the repository. `make` has most of them too.

| Command                        | What it does                                                         |
| ------------------------------ | -------------------------------------------------------------------- |
| `npm run dev`                  | Runs the shop, and Drupal if it is not running                       |
| `npm run start`                | Generates the shop and serves it, as the hosted demo does            |
| `npm run stop`                 | Stops Drupal                                                         |
| `npm run login`                | Prints a link that signs you in to Drupal                            |
| `npm run info`                 | Shows the versions and addresses in use                              |
| `npm run drush -- <command>`   | Runs Drush                                                           |
| `npm run reset`                | Deletes the local Drupal's database. `npm run setup` makes a new one |
| `npm run devtools -- <script>` | Runs one of the [backend scripts](../drupal/.devtools/README.md)     |

Drupal answers JSON:API directly too:

```bash
curl http://127.0.0.1:8888/jsonapi/products/physical
```

## Dev container

The dev container has Node, PHP and Composer in it, and runs the setup when it first opens. Then run `npm run dev`.

| Tool                        | How                                                               |
| --------------------------- | ----------------------------------------------------------------- |
| VS Code                     | Open the folder, then run **Dev Containers: Reopen in Container** |
| [DevPod](https://devpod.sh) | `devpod up https://github.com/druxt/druxt-example-commerce`       |

## Windows

The backend scripts need a Unix shell. Use the dev container, or run the same commands inside WSL2.

## DDEV and Lando

The DDEV and Lando files in `drupal/` don't install this shop yet. Use one of the ways above.
