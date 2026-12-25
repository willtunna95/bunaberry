// Bunaberry checkout page: Stripe Elements on a Checkout Session (ui_mode "elements").
// Card details go straight from Stripe's fields to Stripe; we only see the session.
(function () {
  const KEY = "bunaberry_cart_v1";
  const $ = (sel) => document.querySelector(sel);
  const form = $("[data-checkout-form]");
  if (!form) return;
  const payBtn = $("[data-pay]");
  const errEl = $("[data-error]");
  const showError = (msg) => { errEl.textContent = msg || ""; };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const basket = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };

  // Theme comes from the site's CSS variables, so the rebrand restyles the payment fields too.
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const accent = v("--accent-text", "#1f2b1c");
  const ink = v("--ink", "#1f2b1c");
  const appearance = {
    theme: "flat",
    variables: {
      colorPrimary: accent,
      colorBackground: v("--paper", "#fffaf2"),
      colorText: ink,
      colorTextSecondary: v("--muted", "#6d625a"),
      colorDanger: "#b42318",
      fontFamily: v("--body", "system-ui, sans-serif"),
      fontSizeBase: "16px",
      borderRadius: "10px",
      spacingUnit: "4px",
    },
    rules: {
      ".Input": { border: `1.5px solid ${ink}`, boxShadow: "none", padding: "12px" },
      ".Input:focus": { borderColor: accent, boxShadow: `0 0 0 2px ${accent}33` },
      ".Label": { fontWeight: "600" },
      ".Tab": { border: `1.5px solid ${ink}`, boxShadow: "none" },
      ".Tab--selected": { borderColor: accent, boxShadow: `0 0 0 1px ${accent}` },
      ".AccordionItem": { border: `1.5px solid ${ink}`, boxShadow: "none" },
    },
  };

  async function getSessionKeys() {
    let out = null;
    try { out = JSON.parse(sessionStorage.getItem("bunaberry_checkout")); } catch {}
    sessionStorage.removeItem("bunaberry_checkout");
    if (out?.clientSecret) return out;
    const res = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: basket() }),
    });
    out = await res.json();
    if (!res.ok || !(out.url || out.clientSecret)) throw new Error(out.error || "Checkout is not available yet.");
    return out;
  }

  function render(session) {
    $("[data-lines]").innerHTML = session.lineItems.map((li) => `
      <li><span class="co-qty">${li.quantity}×</span>
        <span class="co-name"><strong>${esc(li.name)}</strong>${li.description ? `<br><span class="notes">${esc(li.description)}</span>` : ""}</span>
        <span class="co-amt">${esc(li.subtotal.amount)}</span></li>`).join("");
    const t = session.total;
    const ship = session.shippingOptions?.[0];
    const rows = [["Subtotal", t.subtotal.amount]];
    if (t.shippingRate) rows.push([`Delivery${ship ? ` (${ship.displayName})` : ""}`, t.shippingRate.minorUnitsAmount === 0 ? "Free" : t.shippingRate.amount]);
    if (t.discount && t.discount.minorUnitsAmount) rows.push(["Discount", `−${t.discount.amount}`]);
    $("[data-totals]").innerHTML = rows.map(([k, val]) => `<div><dt>${esc(k)}</dt><dd>${esc(val)}</dd></div>`).join("")
      + `<div class="co-grand"><dt>Total</dt><dd>${esc(t.total.amount)}</dd></div>`;
    $("[data-ship-rate]").textContent = ship ? `${ship.displayName}: ${t.shippingRate?.minorUnitsAmount === 0 ? "Free" : ship.amount}` : "";
    payBtn.textContent = `Pay ${t.total.amount}`;
    payBtn.disabled = !session.canConfirm;
  }

  (async () => {
    try {
      if (!basket().length) { location.replace("/cart/"); return; }
      const keys = await getSessionKeys();
      if (keys.url) { location.href = keys.url; return; }
      if (typeof Stripe !== "function") throw new Error("Couldn't load the payment form. Please refresh the page.");

      const stripe = Stripe(keys.publishableKey);
      const checkout = stripe.initCheckoutElementsSdk({
        clientSecret: keys.clientSecret,
        elementsOptions: { appearance, loader: "auto" },
      });
      checkout.on("change", render);

      checkout.createContactDetailsElement().mount("[data-contact]");
      checkout.createShippingAddressElement({ fields: { phone: "always" } }).mount("[data-shipping]");
      checkout.createPaymentElement().mount("[data-payment]");

      const loaded = await checkout.loadActions();
      if (loaded.type === "error") throw new Error(loaded.error?.message || "Couldn't start checkout.");
      const actions = loaded.actions;
      render(actions.getSession());

      // Apple Pay / Google Pay / Link buttons; hidden when none are available.
      const express = checkout.createExpressCheckoutElement({ buttonHeight: 48 });
      express.on("ready", (e) => { if (!e.availablePaymentMethods) $("[data-express-wrap]").hidden = true; });
      express.on("confirm", async (event) => {
        const r = await actions.confirm({ expressCheckoutConfirmEvent: event });
        if (r.type === "error") showError(r.error.message);
      });
      express.mount("[data-express]");

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        showError("");
        payBtn.disabled = true;
        payBtn.textContent = "Processing…";
        // On success Stripe redirects to /thanks/; we only get here on an error.
        const r = await actions.confirm();
        if (r.type === "error") showError(r.error.message);
        render(actions.getSession());
      });
    } catch (ex) {
      showError(ex.message);
      payBtn.textContent = "Checkout unavailable";
    }
  })();
})();
