# Bunaberry Coffee Roasters

Website for bunaberry.co.uk: a Cloudflare Worker that serves a static shop and takes payment with Stripe Checkout.

- `data/products.json` is the product catalogue and shipping rules. The Worker prices checkout from this file.
- `src/pages/` are the page bodies; `build.mjs` wraps them in the shared layout and generates product pages into `dist/`.
- `src/assets/` holds CSS and the basket script.
- `src/worker.js` handles `/api/checkout` and `/api/stripe-webhook`; everything else is static.
- `migrations/` holds the D1 schema for orders.

Pushes to `main` deploy to production via Cloudflare Workers Builds; other branches get preview URLs.
Secrets live in Cloudflare only: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.

Local: `node build.mjs && npx wrangler dev`.

## Shop preview

While the coming soon page is live on `main`, the shop on `site-v1` deploys to a separate Worker,
`bunaberry-shop-preview` (`npx wrangler deploy --env shop-preview`), served on its workers.dev URL.
