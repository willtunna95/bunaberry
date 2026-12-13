// Tiny cart kept in localStorage (strictly necessary for the shop, so no consent needed).
// Prices shown here are for display only: the Worker re-prices everything at checkout.
(function () {
  const KEY = "bunaberry_cart_v1";
  const data = window.BUNA || { products: [], shipping: {} };
  const variants = {};
  for (const p of data.products) for (const v of p.variants) variants[v.id] = { product: p, variant: v };

  const gbp = (pence) => "£" + (pence / 100).toFixed(2);
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
  const save = (items) => { localStorage.setItem(KEY, JSON.stringify(items)); renderCount(); };

  function renderCount() {
    const n = load().reduce((a, i) => a + i.qty, 0);
    document.querySelectorAll("[data-cart-count]").forEach((el) => (el.textContent = n));
  }

  function add(variantId, grind, qty) {
    if (!variants[variantId]) return;
    const items = load();
    const hit = items.find((i) => i.variantId === variantId && i.grind === grind);
    if (hit) hit.qty = Math.min(hit.qty + qty, 20);
    else items.push({ variantId, grind, qty });
    save(items);
  }

  // Product page form
  const form = document.querySelector("[data-add-to-cart]");
  if (form) {
    const priceEl = document.querySelector("[data-price]");
    const update = () => {
      const v = form.querySelector("input[name=variant]:checked");
      if (v && priceEl) priceEl.textContent = gbp(variants[v.value].variant.price_pence);
    };
    form.addEventListener("change", update);
    update();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      add(fd.get("variant"), fd.get("grind"), Math.max(1, Math.min(20, parseInt(fd.get("qty"), 10) || 1)));
      const btn = form.querySelector("button[type=submit]");
      btn.textContent = "Added!";
      setTimeout(() => (btn.textContent = "Add to basket"), 1500);
    });
  }

  // Cart page
  const cartEl = document.querySelector("[data-cart]");
  if (cartEl) {
    const render = () => {
      const items = load().filter((i) => variants[i.variantId]);
      if (!items.length) {
        cartEl.innerHTML = '<p>Your basket is empty.</p><p><a class="btn" href="/shop/">Shop coffee</a></p>';
        return;
      }
      let subtotal = 0;
      const rows = items.map((i, idx) => {
        const { product, variant } = variants[i.variantId];
        const line = variant.price_pence * i.qty;
        subtotal += line;
        return `<tr>
          <td><strong>${product.name}</strong><br><span class="notes">${variant.label} · ${i.grind}</span></td>
          <td><input class="qty" type="number" min="1" max="20" value="${i.qty}" data-idx="${idx}" aria-label="Quantity"></td>
          <td>${gbp(line)}</td>
          <td><button class="linkbtn" data-remove="${idx}">Remove</button></td></tr>`;
      }).join("");
      const s = data.shipping;
      const ship = subtotal >= s.free_over_pence ? 0 : s.standard_pence;
      cartEl.innerHTML = `<table class="cart-table"><thead><tr><th>Coffee</th><th>Qty</th><th>Price</th><th></th></tr></thead><tbody>${rows}</tbody></table>
        <div class="cart-summary"><div>
          <div class="row"><span>Subtotal</span><strong>${gbp(subtotal)}</strong></div>
          <div class="row"><span>Delivery (${s.label})</span><strong>${ship ? gbp(ship) : "Free"}</strong></div>
          <p class="notes">Free delivery over ${gbp(s.free_over_pence)}.</p>
          <button class="btn" data-checkout style="width:100%">Checkout</button>
          <p class="notes" data-error role="alert"></p>
        </div></div>`;
      cartEl.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => {
        const all = load(); all.splice(+b.dataset.remove, 1); save(all); render();
      }));
      cartEl.querySelectorAll("input.qty").forEach((inp) => inp.addEventListener("change", () => {
        const all = load(); all[+inp.dataset.idx].qty = Math.max(1, Math.min(20, parseInt(inp.value, 10) || 1)); save(all); render();
      }));
      cartEl.querySelector("[data-checkout]").addEventListener("click", checkout);
    };
    render();
  }

  async function startCheckout() {
    const res = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: load() }),
    });
    const out = await res.json();
    if (!res.ok || !(out.url || out.clientSecret)) throw new Error(out.error || "Checkout is not available yet.");
    return out;
  }

  // Basket button: go to our own checkout page (or Stripe's hosted page as a fallback).
  async function checkout(e) {
    const btn = e.currentTarget;
    const err = document.querySelector("[data-error]");
    btn.disabled = true; btn.textContent = "Loading…"; err.textContent = "";
    try {
      const out = await startCheckout();
      if (out.url) { window.location.href = out.url; return; }
      sessionStorage.setItem("bunaberry_checkout", JSON.stringify(out));
      window.location.href = "/checkout/";
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false; btn.textContent = "Checkout";
    }
  }

  // /checkout/ page: mount Stripe's embedded payment form.
  const mountEl = document.querySelector("[data-checkout-mount]");
  if (mountEl) {
    (async () => {
      const err = document.querySelector("[data-error]");
      try {
        if (!load().length) { window.location.replace("/cart/"); return; }
        let out = null;
        try { out = JSON.parse(sessionStorage.getItem("bunaberry_checkout")); } catch {}
        sessionStorage.removeItem("bunaberry_checkout");
        if (!out?.clientSecret) out = await startCheckout();
        if (out.url) { window.location.href = out.url; return; }
        if (typeof Stripe !== "function") throw new Error("Couldn't load the payment form. Please refresh the page.");
        const stripe = Stripe(out.publishableKey);
        const page = await stripe.createEmbeddedCheckoutPage({ fetchClientSecret: async () => out.clientSecret });
        mountEl.textContent = "";
        page.mount(mountEl);
      } catch (ex) {
        mountEl.textContent = "";
        err.textContent = ex.message;
      }
    })();
  }

  if (document.querySelector("[data-clear-cart]")) save([]);
  renderCount();
})();
