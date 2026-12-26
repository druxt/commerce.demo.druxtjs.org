# Operator console

A second Nuxt app on the same Drupal, for whoever runs a demo of the shop.

- Start a demo session, and share its link or QR code.
- Watch the orders from that session arrive as shoppers check out.
- Move an order along. The shopper's order page follows at once.

It needs a [real Drupal](../docs/development.md), because it signs in.

## Run it

With the shop and Drupal running:

```bash
cd operator
npm install
BASE_URL=http://127.0.0.1:8888 STOREFRONT_ORIGIN=http://127.0.0.1:3000 PORT=3001 npm run dev
```

Open <http://127.0.0.1:3001>.

| Account    | Password                                  | What it can do                                  |
| ---------- | ----------------------------------------- | ----------------------------------------------- |
| `operator` | `operator`, or `OPERATOR_PASSWORD` if set | Run the store                                   |
| `shopper`  | `shopper`, or `SHOPPER_PASSWORD` if set   | Sign in, and be told it can't operate the store |

Drupal reads those two variables when it is installed.

## How it works

- The console's server signs in to Drupal through its own Simple OAuth consumer, `commerce_operator`. The browser never holds the consumer's details.
- Moving an order is a JSON:API `PATCH` of its state. Commerce's workflow decides, and the console shows Drupal's answer under the order.
- A console sees only the sessions it holds.
- In production it is the `ops` service, built by `.docker/Dockerfile.ops`. `server/start.js` serves it and proxies Drupal on the same address.
