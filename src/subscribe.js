// POST /api/subscribe: stores a mailing-list signup in D1 (binding DB).
// Accepts JSON (fetch) or a normal form post (no-JS fallback, redirects back).
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const CONSENT_TEXT = "Email me when Bunaberry launches and about new coffees. Unsubscribe any time.";

export async function subscribe(request, env) {
  const isForm = (request.headers.get("content-type") || "").includes("application/x-www-form-urlencoded");
  let data = {};
  try {
    data = isForm ? Object.fromEntries(await request.formData()) : await request.json();
  } catch { /* fall through to validation */ }
  const reply = (ok, msg, status) => isForm
    ? Response.redirect(new URL(ok ? "/?subscribed=1#signup" : "/?subscribed=0#signup", request.url).toString(), 303)
    : new Response(JSON.stringify({ ok, message: msg }), { status, headers: { "content-type": "application/json" } });

  // Honeypot: bots fill the hidden "website" field. Pretend success.
  if (data.website) return reply(true, "Thanks!", 200);
  const email = String(data.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return reply(false, "Please enter a valid email address.", 400);
  if (!env.DB) return reply(false, "Sign-ups aren't open yet.", 503);

  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS subscribers (
    email TEXT PRIMARY KEY, created TEXT NOT NULL, source TEXT, consent_text TEXT, country TEXT, unsubscribed TEXT)`).run();
  await env.DB.prepare(`INSERT INTO subscribers (email, created, source, consent_text, country) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET unsubscribed = NULL`)
    .bind(email, new Date().toISOString(), String(data.source || "coming-soon").slice(0, 40), CONSENT_TEXT,
      request.cf?.country || null)
    .run();
  return reply(true, "You're on the list. We'll be in touch when we launch.", 200);
}
