// Bunaberry Worker: serves the static site (dist/) and two API routes.
//   POST /api/checkout        -> creates a Stripe Checkout Session from the basket
//   POST /api/stripe-webhook  -> records paid orders (D1, when bound)
// Secrets (set in Cloudflare, never in the repo): STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// STRIPE_PUBLISHABLE_KEY (public, but stored as a secret so deploys keep it) turns on our own /checkout/ page
import catalogue from "../data/products.json";
import { subscribe } from "./subscribe.js";

const variants = new Map();
for (const p of catalogue.products) for (const v of p.variants) variants.set(v.id, { p, v });

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/checkout" && request.method === "POST") return checkout(request, env, url);
    if (url.pathname === "/api/checkout-status" && request.method === "GET") return checkoutStatus(env, url);
    if (url.pathname === "/api/stripe-webhook" && request.method === "POST") return webhook(request, env);
    if (url.pathname === "/api/subscribe" && request.method === "POST") return subscribe(request, env);
    if (url.pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);
    return env.ASSETS.fetch(request);
  },
};

async function stripe(env, path, params) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error?.message || "Stripe error");
  return out;
}

async function checkout(request, env, url) {
  if (!env.STRIPE_SECRET_KEY) return json({ error: "The shop isn't open for orders yet." }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
  const items = Array.isArray(body?.items) ? body.items.slice(0, 30) : [];

  const params = new URLSearchParams();
  let subtotal = 0;
  let n = 0;
  for (const item of items) {
    const hit = variants.get(item?.variantId);
    const grind = catalogue.grinds.includes(item?.grind) ? item.grind : null;
    const qty = Math.trunc(Number(item?.qty));
    if (!hit || !grind || !(qty >= 1 && qty <= 20)) continue;
    const { p, v } = hit;
    subtotal += v.price_pence * qty;
    params.set(`line_items[${n}][quantity]`, String(qty));
    params.set(`line_items[${n}][price_data][currency]`, "gbp");
    params.set(`line_items[${n}][price_data][unit_amount]`, String(v.price_pence));
    params.set(`line_items[${n}][price_data][product_data][name]`, `${p.name} ${v.label}`);
    params.set(`line_items[${n}][price_data][product_data][description]`, grind);
    params.set(`line_items[${n}][price_data][product_data][metadata][variant_id]`, v.id);
    params.set(`line_items[${n}][price_data][product_data][metadata][grind]`, grind);
    n++;
  }
  if (!n) return json({ error: "Your basket is empty." }, 400);

  const s = catalogue.shipping;
  const shipping = subtotal >= s.free_over_pence ? 0 : s.standard_pence;
  const origin = env.SITE_URL || url.origin;
  // Our own /checkout/ page builds the form from Stripe Elements (ui_mode "elements"),
  // so customers stay on the site. It needs the publishable key (a public value) in
  // the browser; without it, fall back to Stripe's hosted page.
  const embedded = Boolean(env.STRIPE_PUBLISHABLE_KEY);
  params.set("mode", "payment");
  if (embedded) {
    params.set("ui_mode", "elements");
    params.set("return_url", `${origin}/thanks/?session_id={CHECKOUT_SESSION_ID}`);
  } else {
    params.set("success_url", `${origin}/thanks/?session_id={CHECKOUT_SESSION_ID}`);
    params.set("cancel_url", `${origin}/cart/`);
  }
  params.set("shipping_address_collection[allowed_countries][0]", "GB");
  params.set("phone_number_collection[enabled]", "true");
  params.set("shipping_options[0][shipping_rate_data][type]", "fixed_amount");
  params.set("shipping_options[0][shipping_rate_data][display_name]", shipping ? s.label : `${s.label} (free)`);
  params.set("shipping_options[0][shipping_rate_data][fixed_amount][amount]", String(shipping));
  params.set("shipping_options[0][shipping_rate_data][fixed_amount][currency]", "gbp");

  try {
    const session = await stripe(env, "checkout/sessions", params);
    if (embedded) return json({ clientSecret: session.client_secret, publishableKey: env.STRIPE_PUBLISHABLE_KEY });
    return json({ url: session.url });
  } catch (e) {
    console.error("checkout failed", e.message);
    return json({ error: "Sorry, checkout failed. Please try again." }, 502);
  }
}

// Used by the thanks page: did this Checkout Session actually complete?
async function checkoutStatus(env, url) {
  const id = url.searchParams.get("session_id") || "";
  if (!env.STRIPE_SECRET_KEY || !/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: "Bad request" }, 400);
  const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${id}`, {
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  if (!res.ok) return json({ error: "Not found" }, 404);
  const s = await res.json();
  return json({ status: s.status, payment_status: s.payment_status });
}

// Stripe signature check (https://docs.stripe.com/webhooks#verify-manually)
async function verify(payload, header, secret) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2)));
  const t = Number(parts.t);
  const sigs = header.split(",").filter((kv) => kv.startsWith("v1=")).map((kv) => kv.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const enc = new TextEncoder();
  return sigs.some((s) => s.length === hex.length && crypto.subtle.timingSafeEqual(enc.encode(s), enc.encode(hex)));
}

async function webhook(request, env) {
  const payload = await request.text();
  if (!(await verify(payload, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("Bad signature", { status: 400 });
  }
  const event = JSON.parse(payload);
  if (event.type === "checkout.session.completed" && event.data.object.payment_status === "paid") {
    const s = event.data.object;
    const ship = s.collected_information?.shipping_details || s.shipping_details || {};
    const order = {
      id: s.id,
      created: new Date(s.created * 1000).toISOString(),
      email: s.customer_details?.email || "",
      name: ship.name || s.customer_details?.name || "",
      phone: s.customer_details?.phone || "",
      address: JSON.stringify(ship.address || {}),
      amount_total: s.amount_total,
      amount_shipping: s.total_details?.amount_shipping ?? 0,
      livemode: s.livemode ? 1 : 0,
    };
    let lines = [];
    try {
      const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${s.id}/line_items?limit=100&expand[]=data.price.product`, {
        headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` },
      });
      const out = await res.json();
      lines = (out.data || []).map((li) => ({
        variant_id: li.price?.product?.metadata?.variant_id || "",
        grind: li.price?.product?.metadata?.grind || "",
        description: li.description,
        qty: li.quantity,
        amount: li.amount_total,
      }));
    } catch (e) { console.error("line items fetch failed", e.message); }

    console.log("ORDER", JSON.stringify({ ...order, lines }));
    if (env.DB) await ensureOrderTables(env.DB);
    const seen = env.DB && (await env.DB.prepare("SELECT 1 FROM orders WHERE id = ?").bind(order.id).first());
    if (env.DB && !seen) {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO orders (id, created, email, name, phone, address, amount_total, amount_shipping, livemode, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid')`).bind(order.id, order.created, order.email, order.name, order.phone,
          order.address, order.amount_total, order.amount_shipping, order.livemode),
        ...lines.map((l) => env.DB.prepare(`INSERT INTO order_lines (order_id, variant_id, grind, description, qty, amount) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(order.id, l.variant_id, l.grind, l.description, l.qty, l.amount)),
      ]);
    }
  }
  return json({ received: true });
}

// Mirrors migrations/0001_orders.sql so a fresh database works without a manual step.
async function ensureOrderTables(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, created TEXT NOT NULL, email TEXT, name TEXT, phone TEXT,
      address TEXT, amount_total INTEGER NOT NULL, amount_shipping INTEGER NOT NULL DEFAULT 0, livemode INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'paid', roasted_at TEXT, posted_at TEXT, tracking TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS order_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id),
      variant_id TEXT, grind TEXT, description TEXT, qty INTEGER NOT NULL, amount INTEGER NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS order_lines_order ON order_lines(order_id)`),
  ]);
}
