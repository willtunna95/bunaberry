// Bunaberry admin: orders, roast plan, packing slips, Royal Mail Click & Drop, subscribers.
// Server-rendered HTML under /admin, protected by a password (secret ADMIN_PASSWORD).
// Optional secret RM_CLICKDROP_API_KEY turns on the Royal Mail Click & Drop buttons.
import catalogue from "../data/products.json";

const STATUS = {
  paid: { label: "To roast", tone: "warn" },
  roasted: { label: "Roasted, to post", tone: "info" },
  posted: { label: "Posted", tone: "ok" },
  cancelled: { label: "Cancelled", tone: "muted" },
};
const TABS = [
  ["paid", "To roast"],
  ["roasted", "To post"],
  ["posted", "Posted"],
  ["cancelled", "Cancelled"],
  ["all", "All"],
];
const FUL = catalogue.fulfilment || { roast_loss_pct: 15, packaging_grams_per_bag: 40, large_letter_max_grams: 700 };
const variantInfo = new Map();
for (const p of catalogue.products) for (const v of p.variants) variantInfo.set(v.id, { product: p, variant: v });
const COOKIE = "bb_admin";
const SESSION_DAYS = 30;
const RM_API = "https://api.parcel.royalmail.com/api/v1";

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const gbp = (p) => "£" + ((Number(p) || 0) / 100).toFixed(2);
const when = (iso) => iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
const day = (iso) => iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric" }) : "";
const addr = (json) => { try { return JSON.parse(json || "{}"); } catch { return {}; } };
const addrLines = (a) => [a.line1, a.line2, a.city, a.state, a.postal_code, a.country && a.country !== "GB" ? a.country : ""].filter(Boolean);
const shortId = (id) => "#" + String(id).slice(-6).toUpperCase();
const html = (body, status = 200, headers = {}) => new Response(body, {
  status,
  headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "same-origin", "x-frame-options": "DENY", ...headers },
});
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store", ...headers } });
const gramsOf = (variantId) => variantInfo.get(variantId)?.variant.grams || 0;
const coffeeOf = (variantId) => variantInfo.get(variantId)?.product.name || "Unknown coffee";

// ---------- auth ----------
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
async function isLoggedIn(request, env) {
  const raw = (request.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw || !env.ADMIN_PASSWORD) return false;
  const [exp, sig] = raw.slice(COOKIE.length + 1).split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, await hmac(env.ADMIN_PASSWORD + "|session", exp));
}
async function sessionCookie(env) {
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  const sig = await hmac(env.ADMIN_PASSWORD + "|session", exp);
  return `${COOKIE}=${exp}.${sig}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
}
// Forms only post from our own pages (SameSite cookie + Origin check).
function sameOrigin(request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

// ---------- schema ----------
export async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, created TEXT NOT NULL, email TEXT, name TEXT, phone TEXT,
      address TEXT, amount_total INTEGER NOT NULL, amount_shipping INTEGER NOT NULL DEFAULT 0, livemode INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'paid', roasted_at TEXT, posted_at TEXT, tracking TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS order_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id),
      variant_id TEXT, grind TEXT, description TEXT, qty INTEGER NOT NULL, amount INTEGER NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS order_events (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS order_events_order ON order_events(order_id)`),
  ]);
  const cols = new Set((await db.prepare("PRAGMA table_info(orders)").all()).results.map((c) => c.name));
  const add = [["notes", "TEXT"], ["payment_intent", "TEXT"], ["carrier", "TEXT"], ["rm_order_id", "TEXT"], ["cancelled_at", "TEXT"]]
    .filter(([c]) => !cols.has(c));
  for (const [c, t] of add) await db.prepare(`ALTER TABLE orders ADD COLUMN ${c} ${t}`).run();
}
export async function logEvent(db, orderId, text) {
  await db.prepare("INSERT INTO order_events (order_id, at, text) VALUES (?, ?, ?)").bind(orderId, new Date().toISOString(), text).run();
}

// ---------- layout ----------
const CSS = `
@font-face{font-family:Gluten;src:url(/fonts/gluten-extrabold.woff2) format("woff2");font-weight:800;font-display:swap}
:root{--cream:#ffedce;--paper:#fff8ec;--ink:#25393b;--muted:#55625f;--accent:#9a5f26;--line:#e3d6c2;--ok:#1f7a3d;--info:#1f5fa8;--warn:#b25b00}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--cream);color:var(--ink)}
a{color:inherit}.app{display:grid;grid-template-columns:220px 1fr;min-height:100vh}
nav.side{background:var(--ink);color:var(--paper);padding:18px 12px;display:flex;flex-direction:column;gap:2px}
nav.side .brand{font:800 1.5rem Gluten,"Arial Rounded MT Bold",system-ui,sans-serif;color:#c4803e;padding:4px 10px 14px;text-decoration:none}
nav.side a{color:var(--paper);text-decoration:none;padding:8px 10px;border-radius:8px;display:flex;justify-content:space-between}
nav.side a:hover,nav.side a[aria-current]{background:#ffffff1a}nav.side .count{background:var(--accent);border-radius:99px;padding:0 8px;font-size:.8rem;font-weight:700}
nav.side form{margin-top:auto}nav.side button{all:unset;cursor:pointer;padding:8px 10px;opacity:.7}
main{padding:24px 28px;max-width:1150px;width:100%}h1{font:900 italic 1.8rem "Arial Black",system-ui,sans-serif;margin:0 0 16px}
h2{font-size:1.05rem;margin:0 0 10px}.muted{color:var(--muted)}.small{font-size:.85rem}
.card{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:16px}
.grid{display:grid;gap:16px}.g2{grid-template-columns:2fr 1fr}.g4{grid-template-columns:repeat(4,1fr)}
.stat b{display:block;font-size:1.7rem}.tabs{display:flex;gap:6px;margin-bottom:14px;flex-wrap:wrap}
.tabs a{padding:6px 12px;border-radius:99px;text-decoration:none;border:1px solid var(--line);background:var(--paper)}
.tabs a[aria-current]{background:var(--ink);color:var(--paper);border-color:var(--ink)}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:.78rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}tr.row:hover{background:#fff}
.pill{display:inline-block;padding:1px 9px;border-radius:99px;font-size:.78rem;font-weight:700;border:1px solid currentColor;white-space:nowrap}
.ok{color:var(--ok)}.info{color:var(--info)}.warn{color:var(--warn)}.muted.pill{color:var(--muted)}
.btn{display:inline-block;background:var(--accent);color:#fff;border:0;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer;text-decoration:none;font-size:.9rem}
.btn.alt{background:var(--ink)}.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--ink)}.btn:disabled{opacity:.5}
.actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}input[type=text],input[type=password],input[type=search],textarea,select{font:inherit;padding:8px 10px;border:1px solid #bfae95;border-radius:8px;background:#fff}
textarea{width:100%;min-height:70px}.flash{background:#e9f6ec;border:1px solid #b6dfc0;padding:10px 14px;border-radius:10px;margin-bottom:14px}
.flash.err{background:#fdecea;border-color:#f3b8b0}.test{background:#fff3cd;color:#7a5b00;font-size:.75rem;padding:0 6px;border-radius:4px;font-weight:700}
ul.events{list-style:none;padding:0;margin:0}ul.events li{padding:6px 0;border-bottom:1px dashed var(--line)}
@media(max-width:800px){.app{grid-template-columns:1fr}nav.side{flex-direction:row;flex-wrap:wrap}nav.side form{margin:0}.g2,.g4{grid-template-columns:1fr 1fr}main{padding:16px}}
`;
function page(title, body, { nav = "", counts = {} } = {}) {
  const link = (href, label, key, count) =>
    `<a href="${href}"${nav === key ? ' aria-current="page"' : ""}><span>${label}</span>${count ? `<span class="count">${count}</span>` : ""}</a>`;
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · Bunaberry admin</title><style>${CSS}</style></head><body>
<div class="app"><nav class="side"><a class="brand" href="/admin">Bunaberry</a>
${link("/admin", "Home", "home")}
${link("/admin/orders?status=paid", "Orders", "orders", (counts.paid || 0) + (counts.roasted || 0))}
${link("/admin/roast", "Roast plan", "roast")}
${link("/admin/subscribers", "Mailing list", "subs")}
${link("/admin/settings", "Settings", "settings")}
<a href="/" target="_blank" rel="noopener">View shop ↗</a>
<form method="post" action="/admin/logout"><button>Log out</button></form></nav>
<main>${body}</main></div></body></html>`;
}
function loginPage(msg = "") {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Log in · Bunaberry admin</title><style>${CSS} .login{max-width:360px;margin:12vh auto;padding:0 16px}</style></head><body><div class="login card">
<h1>Bunaberry admin</h1>${msg ? `<p class="flash err">${esc(msg)}</p>` : ""}
<form method="post" action="/admin/login"><p><label>Password<br><input type="password" name="password" autocomplete="current-password" required autofocus style="width:100%"></label></p>
<button class="btn" style="width:100%">Log in</button></form></div></body></html>`;
}
const pill = (status) => { const s = STATUS[status] || { label: status, tone: "muted" }; return `<span class="pill ${s.tone}">${esc(s.label)}</span>`; };
const flash = (url) => {
  const m = url.searchParams.get("msg"), e = url.searchParams.get("err");
  return (m ? `<p class="flash">${esc(m)}</p>` : "") + (e ? `<p class="flash err">${esc(e)}</p>` : "");
};

// ---------- data ----------
async function counts(db) {
  const r = await db.prepare("SELECT status, COUNT(*) n FROM orders GROUP BY status").all();
  return Object.fromEntries(r.results.map((x) => [x.status, x.n]));
}
async function linesFor(db, ids) {
  if (!ids.length) return new Map();
  const r = await db.prepare(`SELECT * FROM order_lines WHERE order_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`).bind(...ids).all();
  const m = new Map();
  for (const l of r.results) { if (!m.has(l.order_id)) m.set(l.order_id, []); m.get(l.order_id).push(l); }
  return m;
}
async function getOrders(db, ids) {
  if (!ids.length) return [];
  const r = await db.prepare(`SELECT * FROM orders WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY created`).bind(...ids).all();
  const lines = await linesFor(db, ids);
  return r.results.map((o) => ({ ...o, lines: lines.get(o.id) || [] }));
}
const lineSummary = (lines) => lines.map((l) => `${l.qty}× ${esc(l.description)}${l.grind ? ` <span class="muted">(${esc(l.grind)})</span>` : ""}`).join("<br>");
const orderGrams = (lines) => lines.reduce((g, l) => g + gramsOf(l.variant_id) * l.qty, 0);
const bagCount = (lines) => lines.reduce((n, l) => n + l.qty, 0);
const parcelWeight = (lines) => orderGrams(lines) + bagCount(lines) * FUL.packaging_grams_per_bag;

// ---------- pages ----------
async function home(db, url, c) {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const rev = await db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount_total),0) t FROM orders WHERE created >= ? AND status != 'cancelled'").bind(since).first();
  const recent = (await db.prepare("SELECT * FROM orders ORDER BY created DESC LIMIT 8").all()).results;
  const lines = await linesFor(db, recent.map((o) => o.id));
  const subs = await db.prepare("SELECT COUNT(*) n FROM subscribers WHERE unsubscribed IS NULL").first().catch(() => ({ n: 0 }));
  return page("Home", `${flash(url)}<h1>Home</h1>
<div class="grid g4">
 <a class="card stat" href="/admin/orders?status=paid" style="text-decoration:none"><span class="muted">To roast</span><b>${c.paid || 0}</b></a>
 <a class="card stat" href="/admin/orders?status=roasted" style="text-decoration:none"><span class="muted">To post</span><b>${c.roasted || 0}</b></a>
 <div class="card stat"><span class="muted">Sales, last 30 days</span><b>${gbp(rev.t)}</b><span class="small muted">${rev.n} orders</span></div>
 <a class="card stat" href="/admin/subscribers" style="text-decoration:none"><span class="muted">Mailing list</span><b>${subs?.n || 0}</b></a>
</div>
<div class="card"><h2>Latest orders</h2>${orderTable(recent, lines, false)}</div>`, { nav: "home", counts: c });
}

function orderTable(orders, lines, selectable) {
  if (!orders.length) return `<p class="muted">No orders here yet.</p>`;
  return `<table><thead><tr>${selectable ? '<th><input type="checkbox" onclick="document.querySelectorAll(\'input[name=id]\').forEach(c=>c.checked=this.checked)" aria-label="Select all"></th>' : ""}
<th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th></tr></thead><tbody>
${orders.map((o) => `<tr class="row">${selectable ? `<td><input type="checkbox" name="id" value="${esc(o.id)}" aria-label="Select ${shortId(o.id)}"></td>` : ""}
<td><a href="/admin/orders/${encodeURIComponent(o.id)}"><b>${shortId(o.id)}</b></a>${o.livemode ? "" : ' <span class="test">TEST</span>'}</td>
<td class="small">${when(o.created)}</td><td>${esc(o.name)}<br><span class="small muted">${esc(addr(o.address).postal_code || "")}</span></td>
<td class="small">${lineSummary(lines.get(o.id) || [])}</td><td>${gbp(o.amount_total)}</td><td>${pill(o.status)}${o.tracking ? `<br><span class="small muted">${esc(o.tracking)}</span>` : ""}</td></tr>`).join("")}
</tbody></table>`;
}

async function ordersPage(db, url, c, env) {
  const status = TABS.some(([k]) => k === url.searchParams.get("status")) ? url.searchParams.get("status") : "paid";
  const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
  let sql = "SELECT * FROM orders WHERE 1=1", args = [];
  if (status !== "all") { sql += " AND status = ?"; args.push(status); }
  if (q) { sql += " AND (name LIKE ? OR email LIKE ? OR id LIKE ? OR address LIKE ? OR tracking LIKE ?)"; const like = `%${q}%`; args.push(like, like, like, like, like); }
  sql += status === "paid" || status === "roasted" ? " ORDER BY created ASC LIMIT 200" : " ORDER BY created DESC LIMIT 200";
  const orders = (await db.prepare(sql).bind(...args).all()).results;
  const lines = await linesFor(db, orders.map((o) => o.id));
  const rm = Boolean(env.RM_CLICKDROP_API_KEY);
  const bulk = {
    paid: `<button class="btn" name="do" value="roasted">Mark roasted</button>`,
    roasted: `${rm ? `<button class="btn alt" name="do" value="clickdrop">Send to Click &amp; Drop</button> <button class="btn ghost" name="do" value="sync">Get tracking from Click &amp; Drop</button>` : ""} <button class="btn" name="do" value="posted">Mark posted</button>`,
    posted: rm ? `<button class="btn ghost" name="do" value="sync">Get tracking from Click &amp; Drop</button>` : "",
  }[status] || "";
  return page("Orders", `${flash(url)}<h1>Orders</h1>
<nav class="tabs">${TABS.map(([k, label]) => `<a href="/admin/orders?status=${k}"${k === status ? ' aria-current="page"' : ""}>${label}${c[k] ? ` (${c[k]})` : ""}</a>`).join("")}</nav>
<form method="get" class="actions" style="margin-bottom:12px"><input type="hidden" name="status" value="${status}"><input type="search" name="q" value="${esc(q)}" placeholder="Search name, email, postcode, tracking"><button class="btn ghost">Search</button></form>
<form method="post" action="/admin/orders/bulk" class="card">
 <div class="actions" style="margin-bottom:10px"><span class="muted small">With selected:</span>
  <button class="btn ghost" formaction="/admin/print" formmethod="get" formtarget="_blank">Print packing slips</button> ${bulk}</div>
 <input type="hidden" name="back" value="${esc(url.pathname + url.search)}">
 ${orderTable(orders, lines, true)}
</form>`, { nav: "orders", counts: c });
}

async function orderPage(db, url, c, env, id) {
  const [o] = await getOrders(db, [id]);
  if (!o) return html(page("Not found", "<h1>Order not found</h1>", { nav: "orders", counts: c }), 404);
  const a = addr(o.address);
  const events = (await db.prepare("SELECT * FROM order_events WHERE order_id = ? ORDER BY at DESC").bind(id).all()).results;
  const stripeLink = o.payment_intent ? `https://dashboard.stripe.com/${o.livemode ? "" : "test/"}payments/${encodeURIComponent(o.payment_intent)}` : "";
  const rm = Boolean(env.RM_CLICKDROP_API_KEY);
  const act = (doing, label, cls = "btn") => `<button class="${cls}" name="do" value="${doing}">${label}</button>`;
  const next = {
    paid: act("roasted", "Mark roasted"),
    roasted: `${rm ? act("clickdrop", o.rm_order_id ? "Re-send to Click &amp; Drop" : "Send to Click &amp; Drop", "btn alt") : ""}`,
    posted: "",
    cancelled: act("reopen", "Reopen order", "btn ghost"),
  }[o.status] || "";
  const trackUrl = o.tracking ? `https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(o.tracking)}` : "";
  return page(`Order ${shortId(o.id)}`, `${flash(url)}
<p class="small"><a href="/admin/orders?status=${o.status}">← Orders</a></p>
<h1>Order ${shortId(o.id)} ${o.livemode ? "" : '<span class="test">TEST</span>'}</h1>
<p>${pill(o.status)} <span class="muted">Placed ${when(o.created)}</span></p>
<div class="grid g2"><div>
 <div class="card"><h2>Items</h2><table><thead><tr><th>Coffee</th><th>Grind</th><th>Qty</th><th>Total</th></tr></thead><tbody>
 ${o.lines.map((l) => `<tr><td>${esc(l.description)}</td><td>${esc(l.grind)}</td><td>${l.qty}</td><td>${gbp(l.amount)}</td></tr>`).join("")}
 <tr><td colspan="3" class="muted">Delivery</td><td>${gbp(o.amount_shipping)}</td></tr><tr><td colspan="3"><b>Total paid</b></td><td><b>${gbp(o.amount_total)}</b></td></tr></tbody></table>
 <p class="small muted">${bagCount(o.lines)} bag(s), about ${parcelWeight(o.lines)}g packed.</p></div>
 <form class="card" method="post" action="/admin/orders/${encodeURIComponent(o.id)}"><h2>Fulfil</h2>
  <div class="actions">${next} <a class="btn ghost" href="/admin/print?id=${encodeURIComponent(o.id)}" target="_blank">Print packing slip</a></div>
  ${o.status !== "cancelled" ? `<p style="margin-top:14px"><label>Tracking number<br><input type="text" name="tracking" value="${esc(o.tracking || "")}" placeholder="e.g. AB123456789GB" style="width:260px"></label>
  ${act("posted", o.status === "posted" ? "Update tracking" : "Mark posted")} ${rm && o.rm_order_id ? act("sync", "Get tracking from Click &amp; Drop", "btn ghost") : ""}</p>` : ""}
  ${trackUrl ? `<p class="small"><a href="${trackUrl}" target="_blank" rel="noopener">Track on Royal Mail ↗</a></p>` : ""}
  ${o.rm_order_id ? `<p class="small muted">Click &amp; Drop order ${esc(o.rm_order_id)}. <a href="https://business.parcel.royalmail.com/orders/" target="_blank" rel="noopener">Open Click &amp; Drop ↗</a></p>` : ""}
 </form>
 <form class="card" method="post" action="/admin/orders/${encodeURIComponent(o.id)}"><h2>Notes</h2>
  <textarea name="notes" placeholder="Private notes, e.g. gift message or roast batch">${esc(o.notes || "")}</textarea>
  <p>${act("notes", "Save notes", "btn ghost")}</p></form>
</div><div>
 <div class="card"><h2>Customer</h2><p><b>${esc(o.name)}</b><br><a href="mailto:${esc(o.email)}">${esc(o.email)}</a>${o.phone ? `<br>${esc(o.phone)}` : ""}</p>
 <h2>Delivery address</h2><p>${esc(o.name)}<br>${addrLines(a).map(esc).join("<br>")}</p></div>
 <div class="card"><h2>Payment</h2><p>${gbp(o.amount_total)} paid by card via Stripe.</p>
 ${stripeLink ? `<p><a class="btn ghost" href="${stripeLink}" target="_blank" rel="noopener">Refund or view in Stripe ↗</a></p>` : ""}
 ${o.status !== "cancelled" ? `<form method="post" action="/admin/orders/${encodeURIComponent(o.id)}" onsubmit="return confirm('Cancel this order? Refund the customer in Stripe separately.')">${act("cancel", "Cancel order", "btn ghost")}</form>` : ""}</div>
 <div class="card"><h2>History</h2><ul class="events">${events.map((e) => `<li><span class="small muted">${when(e.at)}</span><br>${esc(e.text)}</li>`).join("")}<li><span class="small muted">${when(o.created)}</span><br>Order placed and paid</li></ul></div>
</div></div>`, { nav: "orders", counts: c });
}

async function roastPage(db, url, c) {
  const r = await db.prepare(`SELECT l.variant_id, l.grind, SUM(l.qty) qty FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE o.status = 'paid' GROUP BY l.variant_id, l.grind`).all();
  const byCoffee = new Map();
  for (const row of r.results) {
    const name = coffeeOf(row.variant_id);
    if (!byCoffee.has(name)) byCoffee.set(name, { grams: 0, rows: [] });
    const g = gramsOf(row.variant_id) * row.qty;
    byCoffee.get(name).grams += g;
    byCoffee.get(name).rows.push({ ...row, label: variantInfo.get(row.variant_id)?.variant.label || "", g });
  }
  const loss = FUL.roast_loss_pct / 100;
  const total = [...byCoffee.values()].reduce((t, x) => t + x.grams, 0);
  const orders = (await db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'paid'").first()).n;
  return page("Roast plan", `${flash(url)}<h1>Roast plan</h1>
<p class="muted">Everything in <a href="/admin/orders?status=paid">To roast</a> (${orders} orders). Green weight assumes ${FUL.roast_loss_pct}% roast loss; change it in <code>data/products.json</code>.</p>
${byCoffee.size ? `<div class="grid g2">${[...byCoffee].map(([name, x]) => `<div class="card"><h2>${esc(name)}</h2>
<p><b style="font-size:1.4rem">${(x.grams / 1000).toFixed(2)} kg</b> roasted · roast about <b>${(x.grams / (1 - loss) / 1000).toFixed(2)} kg green</b></p>
<table><thead><tr><th>Bag</th><th>Grind</th><th>Bags</th></tr></thead><tbody>${x.rows.sort((a, b) => a.label.localeCompare(b.label)).map((row) =>
  `<tr><td>${esc(row.label)}</td><td>${esc(row.grind)}</td><td>${row.qty}</td></tr>`).join("")}</tbody></table></div>`).join("")}</div>
<div class="card"><b>Total: ${(total / 1000).toFixed(2)} kg roasted, about ${(total / (1 - loss) / 1000).toFixed(2)} kg green.</b></div>` : '<div class="card"><p class="muted">Nothing to roast right now.</p></div>'}`, { nav: "roast", counts: c });
}

async function printPage(db, url) {
  const ids = url.searchParams.getAll("id").slice(0, 100);
  const orders = await getOrders(db, ids);
  const slips = orders.map((o) => {
    const a = addr(o.address);
    return `<section class="slip"><div class="head"><div><img class="brand" src="/img/bunaberry-horizontal-dark.svg" alt="Bunaberry" width="186" height="26"><div class="small">Coffee Roasters · bunaberry.co.uk</div></div>
<div style="text-align:right"><b>Order ${shortId(o.id)}</b><br><span class="small">${day(o.created)}</span></div></div>
<div class="addr"><div class="small">Deliver to</div><b>${esc(o.name)}</b><br>${addrLines(a).map(esc).join("<br>")}</div>
<table><thead><tr><th>Qty</th><th>Coffee</th><th>Grind</th><th>✓</th></tr></thead><tbody>
${o.lines.map((l) => `<tr><td>${l.qty}</td><td>${esc(l.description)}</td><td>${esc(l.grind)}</td><td>☐</td></tr>`).join("")}</tbody></table>
${o.notes ? `<p class="small"><b>Note:</b> ${esc(o.notes)}</p>` : ""}
<p class="thanks">Thank you for ordering from Bunaberry. Questions? hello@bunaberry.co.uk</p></section>`;
  }).join("");
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Packing slips</title><style>
body{font:14px/1.45 system-ui,sans-serif;color:#111;margin:0}.bar{padding:12px;background:#ffedce;display:flex;gap:10px;align-items:center}
.slip{width:190mm;min-height:120mm;margin:10mm auto;padding:8mm;border:1px dashed #bbb;page-break-after:always}
.head{display:flex;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:6px;margin-bottom:12px}
.brand{display:block;height:26px;width:auto;margin-bottom:4px}.small{font-size:12px;color:#555}
.addr{font-size:17px;margin:10px 0 16px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px;border-bottom:1px solid #ddd}
.thanks{margin-top:18px;font-style:italic}@media print{.bar{display:none}.slip{border:0;margin:0 auto}}</style></head><body>
<div class="bar"><button onclick="print()">Print</button><span>${orders.length} packing slip(s)</span></div>
${slips || '<p style="padding:20px">No orders selected.</p>'}</body></html>`;
}

async function subscribersPage(db, url, c) {
  const rows = (await db.prepare("SELECT * FROM subscribers ORDER BY created DESC LIMIT 1000").all().catch(() => ({ results: [] }))).results;
  if (url.searchParams.get("format") === "csv") {
    const csv = "email,signed_up,source,unsubscribed\n" + rows.map((r) => [r.email, r.created, r.source, r.unsubscribed || ""].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    return new Response(csv, { headers: { "content-type": "text/csv", "content-disposition": 'attachment; filename="bunaberry-mailing-list.csv"', "cache-control": "no-store" } });
  }
  const active = rows.filter((r) => !r.unsubscribed);
  return page("Mailing list", `<h1>Mailing list</h1><p class="actions"><span>${active.length} subscribed</span> <a class="btn ghost" href="/admin/subscribers?format=csv">Download CSV</a></p>
<div class="card"><table><thead><tr><th>Email</th><th>Signed up</th><th>Source</th><th></th></tr></thead><tbody>
${rows.map((r) => `<tr><td>${esc(r.email)}</td><td class="small">${when(r.created)}</td><td class="small">${esc(r.source)}</td><td>${r.unsubscribed ? '<span class="pill muted">Unsubscribed</span>' : ""}</td></tr>`).join("") || '<tr><td colspan="4" class="muted">No sign-ups yet.</td></tr>'}
</tbody></table></div>`, { nav: "subs", counts: c });
}

function settingsPage(url, c, env) {
  const row = (ok, label, help) => `<tr><td>${ok ? '<span class="pill ok">On</span>' : '<span class="pill muted">Off</span>'}</td><td><b>${label}</b><br><span class="small muted">${help}</span></td></tr>`;
  return page("Settings", `<h1>Settings</h1><div class="card"><table><tbody>
${row(Boolean(env.STRIPE_SECRET_KEY), "Stripe payments", "Secret STRIPE_SECRET_KEY on the Worker.")}
${row(Boolean(env.STRIPE_WEBHOOK_SECRET), "Order recording", "Secret STRIPE_WEBHOOK_SECRET; Stripe sends paid orders to /api/stripe-webhook.")}
${row(Boolean(env.STRIPE_PUBLISHABLE_KEY), "On-site checkout", "Secret STRIPE_PUBLISHABLE_KEY.")}
${row(Boolean(env.RM_CLICKDROP_API_KEY), "Royal Mail Click &amp; Drop", "Secret RM_CLICKDROP_API_KEY, from Click &amp; Drop → Settings → Integrations → Click &amp; Drop API.")}
</tbody></table></div>
<div class="card"><h2>Delivery and roasting</h2><p>Delivery ${gbp(catalogue.shipping.standard_pence)} (${esc(catalogue.shipping.label)}), free over ${gbp(catalogue.shipping.free_over_pence)}.
Roast loss ${FUL.roast_loss_pct}%. Packaging ${FUL.packaging_grams_per_bag}g per bag. Parcels up to ${FUL.large_letter_max_grams}g go as Large Letter.</p>
<p class="small muted">These live in data/products.json in the website code.</p></div>`, { nav: "settings", counts: c });
}

// ---------- actions ----------
async function setStatus(db, id, to, extra = {}) {
  const now = new Date().toISOString();
  const sets = ["status = ?"], args = [to];
  if (to === "roasted") { sets.push("roasted_at = COALESCE(roasted_at, ?)"); args.push(now); }
  if (to === "posted") { sets.push("posted_at = COALESCE(posted_at, ?)"); args.push(now); }
  if (to === "cancelled") { sets.push("cancelled_at = ?"); args.push(now); }
  if ("tracking" in extra) { sets.push("tracking = ?"); args.push(extra.tracking || null); }
  await db.prepare(`UPDATE orders SET ${sets.join(", ")} WHERE id = ?`).bind(...args, id).run();
}

async function rmFetch(env, path, init = {}) {
  const res = await fetch(RM_API + path, {
    ...init,
    headers: { authorization: env.RM_CLICKDROP_API_KEY, "content-type": "application/json", accept: "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw new Error(`Royal Mail said ${res.status}: ${typeof body === "string" ? body.slice(0, 200) : JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function sendToClickDrop(db, env, orders) {
  const items = orders.map((o) => {
    const a = addr(o.address);
    const weight = Math.max(parcelWeight(o.lines), 1);
    return {
      orderReference: o.id.slice(-40),
      recipient: {
        address: { fullName: o.name, addressLine1: a.line1 || "", addressLine2: a.line2 || undefined, city: a.city || "", county: a.state || undefined, postcode: a.postal_code || "", countryCode: a.country || "GB" },
        phoneNumber: o.phone || undefined,
        emailAddress: o.email || undefined,
      },
      orderDate: o.created,
      subtotal: (o.amount_total - o.amount_shipping) / 100,
      shippingCostCharged: o.amount_shipping / 100,
      total: o.amount_total / 100,
      currencyCode: "GBP",
      packages: [{
        weightInGrams: Math.min(weight, 30000),
        packageFormatIdentifier: weight <= FUL.large_letter_max_grams ? "largeLetter" : "smallParcel",
        contents: o.lines.map((l) => ({ name: `${l.description} (${l.grind})`.slice(0, 800), quantity: l.qty, unitValue: l.amount / l.qty / 100, unitWeightInGrams: gramsOf(l.variant_id) || undefined })),
      }],
    };
  });
  const out = await rmFetch(env, "/orders", { method: "POST", body: JSON.stringify({ items }) });
  let ok = 0;
  for (const created of out.createdOrders || []) {
    const o = orders.find((x) => x.id.slice(-40) === created.orderReference);
    if (!o) continue;
    ok++;
    await db.prepare("UPDATE orders SET rm_order_id = ?, carrier = 'Royal Mail', tracking = COALESCE(?, tracking) WHERE id = ?")
      .bind(String(created.orderIdentifier), created.trackingNumber || null, o.id).run();
    await logEvent(db, o.id, `Sent to Royal Mail Click & Drop (order ${created.orderIdentifier})`);
  }
  const failed = (out.failedOrders || []).map((f) => (f.errors || []).map((e) => e.errorMessage).join("; ")).filter(Boolean);
  return { ok, failed };
}

async function syncTracking(db, env, orders) {
  const withRm = orders.filter((o) => o.rm_order_id);
  if (!withRm.length) return 0;
  const info = await rmFetch(env, `/orders/${withRm.map((o) => o.rm_order_id).join(";")}`);
  let n = 0;
  for (const r of Array.isArray(info) ? info : []) {
    const o = withRm.find((x) => x.rm_order_id === String(r.orderIdentifier));
    const tracking = r.trackingNumber || r.packages?.find((p) => p.trackingNumber)?.trackingNumber;
    if (!o || !tracking || tracking === o.tracking) continue;
    await setStatus(db, o.id, "posted", { tracking });
    await logEvent(db, o.id, `Tracking ${tracking} from Click & Drop; marked posted`);
    n++;
  }
  return n;
}

async function runAction(db, env, ids, doing, form) {
  const orders = await getOrders(db, ids);
  if (!orders.length) return { err: "Select at least one order." };
  if (doing === "roasted") {
    for (const o of orders) if (o.status === "paid") { await setStatus(db, o.id, "roasted"); await logEvent(db, o.id, "Marked roasted"); }
    return { msg: `${orders.length} order(s) marked roasted.` };
  }
  if (doing === "posted") {
    const tracking = form.has("tracking") ? String(form.get("tracking") || "").trim().slice(0, 60) : undefined;
    for (const o of orders) {
      if (o.status === "cancelled") continue;
      await setStatus(db, o.id, "posted", tracking !== undefined ? { tracking } : {});
      await logEvent(db, o.id, tracking ? `Marked posted, tracking ${tracking}` : "Marked posted");
    }
    return { msg: `${orders.length} order(s) marked posted.` };
  }
  if (doing === "cancel") {
    for (const o of orders) { await setStatus(db, o.id, "cancelled"); await logEvent(db, o.id, "Order cancelled"); }
    return { msg: "Order cancelled. Remember to refund it in Stripe." };
  }
  if (doing === "reopen") {
    for (const o of orders) { await setStatus(db, o.id, "paid"); await logEvent(db, o.id, "Order reopened"); }
    return { msg: "Order reopened." };
  }
  if (doing === "notes") {
    const notes = String(form.get("notes") || "").slice(0, 2000);
    await db.prepare("UPDATE orders SET notes = ? WHERE id = ?").bind(notes, orders[0].id).run();
    return { msg: "Notes saved." };
  }
  if (doing === "clickdrop" || doing === "sync") {
    if (!env.RM_CLICKDROP_API_KEY) return { err: "Royal Mail Click & Drop isn't connected yet (see Settings)." };
    try {
      if (doing === "sync") {
        const n = await syncTracking(db, env, orders);
        return { msg: n ? `Got tracking for ${n} order(s).` : "No new tracking numbers yet. Print the labels in Click & Drop first." };
      }
      const r = await sendToClickDrop(db, env, orders.filter((o) => o.status !== "cancelled"));
      return r.failed.length ? { err: `Sent ${r.ok}; failed: ${r.failed.join(" | ")}` } : { msg: `Sent ${r.ok} order(s) to Click & Drop. Buy and print the labels there.` };
    } catch (e) {
      return { err: e.message };
    }
  }
  return { err: "Unknown action." };
}

// ---------- router ----------
export async function admin(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/admin";
  if (!env.ADMIN_PASSWORD) return html(loginPage("The admin isn't set up yet: add an ADMIN_PASSWORD secret to the Worker."), 503);

  if (path === "/admin/login") {
    if (request.method === "POST") {
      const form = await request.formData();
      if (sameOrigin(request) && safeEqual(String(form.get("password") || ""), env.ADMIN_PASSWORD)) {
        return redirect("/admin", { "set-cookie": await sessionCookie(env) });
      }
      await new Promise((r) => setTimeout(r, 800));
      return html(loginPage("That password isn't right."), 401);
    }
    return html(loginPage());
  }
  if (!(await isLoggedIn(request, env))) return request.method === "GET" ? redirect("/admin/login") : new Response("Unauthorised", { status: 401 });
  if (path === "/admin/logout" && request.method === "POST") {
    return redirect("/admin/login", { "set-cookie": `${COOKIE}=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
  }
  if (!env.DB) return html(page("Admin", "<h1>No database bound</h1>"), 500);
  const db = env.DB;
  await ensureSchema(db);
  if (request.method === "POST" && !sameOrigin(request)) return new Response("Bad origin", { status: 403 });

  const c = await counts(db);
  if (path === "/admin") return html(await home(db, url, c));
  if (path === "/admin/orders" && request.method === "GET") return html(await ordersPage(db, url, c, env));
  if (path === "/admin/roast") return html(await roastPage(db, url, c));
  if (path === "/admin/print") return html(await printPage(db, url));
  if (path === "/admin/subscribers") {
    await db.prepare(`CREATE TABLE IF NOT EXISTS subscribers (email TEXT PRIMARY KEY, created TEXT NOT NULL, source TEXT, consent_text TEXT, country TEXT, unsubscribed TEXT)`).run();
    return subscribersPage(db, url, c).then((r) => (r instanceof Response ? r : html(r)));
  }
  if (path === "/admin/settings") return html(settingsPage(url, c, env));

  if (path === "/admin/orders/bulk" && request.method === "POST") {
    const form = await request.formData();
    const back = String(form.get("back") || "/admin/orders");
    const r = await runAction(db, env, form.getAll("id").map(String).slice(0, 100), String(form.get("do") || ""), form);
    const to = new URL(back.startsWith("/admin") ? back : "/admin/orders", url.origin);
    to.searchParams.delete("msg"); to.searchParams.delete("err");
    to.searchParams.set(r.err ? "err" : "msg", r.err || r.msg);
    return redirect(to.pathname + to.search);
  }
  const m = path.match(/^\/admin\/orders\/([A-Za-z0-9_]+)$/);
  if (m) {
    const id = m[1];
    if (request.method === "POST") {
      const form = await request.formData();
      const r = await runAction(db, env, [id], String(form.get("do") || ""), form);
      return redirect(`/admin/orders/${encodeURIComponent(id)}?${r.err ? "err" : "msg"}=${encodeURIComponent(r.err || r.msg)}`);
    }
    return html(await orderPage(db, url, c, env, id));
  }
  return html(page("Not found", "<h1>Not found</h1>", { counts: c }), 404);
}
