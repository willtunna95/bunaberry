// Zero-dependency static build: src/pages/*.html + data/products.json -> dist/
// Each page starts with <!-- title: ... --> and optional <!-- description: ... -->.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "dist");
const data = JSON.parse(readFileSync(join(root, "data/products.json"), "utf8"));
const gbp = (p) => "£" + (p / 100).toFixed(2);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const NAV = [
  ["/shop/", "Shop"],
  ["/cafes/", "Cafés & guest slots"],
  ["/about/", "About"],
  ["/contact/", "Contact"],
];

export const bag = (p, size = "") => `<div class="bag ${size}" style="--c:${p.colour}" aria-hidden="true">
  <div class="bag-brand">Bunaberry</div><div class="bag-face"><div class="bag-smile"></div></div><div class="bag-name">${esc(p.name)}</div></div>`;

function layout({ title, description, body, path }) {
  const publicData = { products: data.products, shipping: data.shipping };
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description || "Small-batch speciality coffee from Bunaberry Coffee Roasters.")}">
<link rel="stylesheet" href="/assets/site.css">
<link rel="preload" href="/fonts/gluten-extrabold.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta name="theme-color" content="#25393b">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
</head>
<body>
<a class="visually-hidden" href="#main">Skip to content</a>
<div class="announce">Free UK delivery on orders over ${gbp(data.shipping.free_over_pence)}</div>
<nav class="topnav" aria-label="Main">
${NAV.map(([href, label]) => `<a href="${href}"${path.startsWith(href) ? ' aria-current="page"' : ""}>${label}</a>`).join("\n")}
</nav>
<header class="header">
  <div class="header-side"><a class="btn small ghost" href="/shop/">Shop</a></div>
  <a class="logo" href="/"><img src="/img/bunaberry-horizontal-copper.svg" alt="Bunaberry Coffee Roasters" width="301" height="42"></a>
  <div class="header-side right"><a class="btn small" href="/cart/">Basket: <span class="cart-count" data-cart-count>0</span></a></div>
</header>
<main id="main">
${body}
</main>
<footer class="site">
  <div class="wrap">
    <div class="cols">
      <div><a class="logo" href="/"><img src="/img/bunaberry-horizontal-cream.svg" alt="Bunaberry" width="258" height="36"></a><p>Small-batch speciality coffee, roasted in East Sussex.</p></div>
      <div><strong>Shop</strong><a href="/shop/">All coffee</a><a href="/cafes/">Guest coffee for cafés</a><a href="/delivery-returns/">Delivery &amp; returns</a></div>
      <div><strong>Info</strong><a href="/about/">About</a><a href="/contact/">Contact</a><a href="/terms/">Terms of sale</a><a href="/privacy/">Privacy &amp; cookies</a></div>
    </div>
    <div class="legal">&copy; ${new Date().getFullYear()} Bunaberry Coffee Roasters</div>
  </div>
</footer>
<script>window.BUNA=${JSON.stringify(publicData)};</script>
<script src="/assets/cart.js" defer></script>
</body>
</html>`;
}

function write(path, html) {
  const file = join(out, path, path.endsWith(".html") ? "" : "index.html");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
}

function meta(src, key) {
  const m = src.match(new RegExp(`<!--\\s*${key}:\\s*(.*?)\\s*-->`));
  return m ? m[1] : "";
}

function productCard(p) {
  const from = Math.min(...p.variants.map((v) => v.price_pence));
  return `<a class="card" href="/shop/${p.slug}/">
  <div class="card-art">${bag(p)}</div>
  <div class="card-body"><span class="eyebrow">${esc(p.roast)} · ${esc(p.origin)}</span><h3>${esc(p.name)}</h3>
  <span class="notes">${p.notes.map(esc).join(", ")}</span><span class="price">From ${gbp(from)}</span></div></a>`;
}

function productPage(p) {
  return `<div class="wrap product">
  <div class="product-art">${bag(p)}</div>
  <div>
    <span class="eyebrow">${esc(p.roast)} · ${esc(p.origin)}</span>
    <h1 class="display">${esc(p.name)}</h1>
    <div class="chips">${p.notes.map((n) => `<span class="chip">${esc(n)}</span>`).join("")}</div>
    <p>${esc(p.blurb)}</p>
    <p class="price" style="font-size:1.6rem" data-price>${gbp(p.variants[0].price_pence)}</p>
    <form data-add-to-cart>
      <fieldset><legend>Size</legend><div class="options">
      ${p.variants.map((v, i) => `<label><input type="radio" name="variant" value="${v.id}"${i === 0 ? " checked" : ""}><span>${esc(v.label)} · ${gbp(v.price_pence)}</span></label>`).join("")}
      </div></fieldset>
      <fieldset><legend>Grind</legend>
        <select name="grind" aria-label="Grind">${data.grinds.map((g) => `<option>${esc(g)}</option>`).join("")}</select>
      </fieldset>
      <fieldset><legend>Quantity</legend><input class="qty" type="number" name="qty" min="1" max="20" value="1" aria-label="Quantity"></fieldset>
      <button class="btn" type="submit">Add to basket</button>
    </form>
    <p class="notes" style="margin-top:18px">Roasted to order and posted within 3 working days. Free UK delivery over ${gbp(data.shipping.free_over_pence)}.</p>
  </div>
</div>`;
}

// Build
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, "src/assets"), join(out, "assets"), { recursive: true });
cpSync(join(root, "src/static"), out, { recursive: true });

const ctx = {
  "{{PRODUCT_GRID}}": data.products.map(productCard).join("\n"),
  "{{HERO_BAG}}": bag(data.products[0]),
  "{{FREE_OVER}}": gbp(data.shipping.free_over_pence),
  "{{SHIPPING}}": gbp(data.shipping.standard_pence),
  "{{SHIPPING_LABEL}}": esc(data.shipping.label),
};

for (const f of readdirSync(join(root, "src/pages"))) {
  if (!f.endsWith(".html")) continue;
  let src = readFileSync(join(root, "src/pages", f), "utf8");
  for (const [k, v] of Object.entries(ctx)) src = src.split(k).join(v);
  const name = f.replace(/\.html$/, "");
  const path = name === "index" ? "/" : name === "404" ? "/404.html" : `/${name}/`;
  write(path, layout({ title: meta(src, "title"), description: meta(src, "description"), body: src, path }));
}

for (const p of data.products) {
  write(`/shop/${p.slug}/`, layout({
    title: `${p.name} | Bunaberry Coffee Roasters`,
    description: `${p.name}: ${p.notes.join(", ")}. ${p.blurb}`,
    body: productPage(p),
    path: "/shop/",
  }));
}
console.log("Built", readdirSync(out).length, "top-level entries into dist/");
