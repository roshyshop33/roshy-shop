// POST /api/manual-order — records an order paid outside the website (PayPal, Revolut, cash…)
// and sends the same order emails as a website order, with the one-tap shipping button.
// Used by the password-protected page at /admin/order. The order is saved in Stripe as a
// customer (with the order number in its metadata), so /api/ship can find it later.
import { stripe, json, newOrderRef, timingSafeEqual } from "../../lib/stripe.js";
import { sendEmail, splitEmails } from "../../lib/email.js";
import { encodeItems, decodeItems, agentEmail, ownerEmail, shipLink } from "../../lib/orders.js";
import { STORE, normalizeRegion, findProduct, toCents, shipsFromIreland } from "../../public/assets/js/store-config.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PAID_VIA = ["PayPal", "Revolut", "Bank transfer", "Cash", "Other"];
const clean = (v, max = 120) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);

export async function onRequestPost({ request, env }) {
  let d;
  try { d = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }

  const adminPassword = String(env.ADMIN_PASSWORD || "").trim();
  if (!adminPassword || !timingSafeEqual(String(d.password || "").trim(), adminPassword)) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: "Wrong password." }, 401);
  }

  const country = clean(d.country, 2).toUpperCase();
  if (country !== "IE" && !STORE.worldwideCountries.includes(country)) return json({ error: "Please choose the country." }, 400);
  const address = {
    line1: clean(d.line1), line2: clean(d.line2), city: clean(d.city, 80),
    state: clean(d.state, 80), postal_code: clean(d.postal_code, 20), country,
  };
  const name = clean(d.name, 80);
  const phone = clean(d.phone, 30);
  const email = clean(d.email, 120).toLowerCase();
  if (!name) return json({ error: "Please enter the customer's name." }, 400);
  if (!address.line1 || !address.city) return json({ error: "Please enter the address and town/city." }, 400);
  if (email && !EMAIL_RE.test(email)) return json({ error: "That email address doesn't look right. Leave it empty if you don't have it." }, 400);

  const product = findProduct(String(d.product || STORE.products[0].id));
  const qty = Math.floor(Number(d.qty));
  if (!product || !(qty >= 1 && qty <= (product.maxPerOrder || 10))) return json({ error: "Please choose a quantity between 1 and 10." }, 400);
  const paidVia = PAID_VIA.includes(d.paidVia) ? d.paidVia : "Other";
  const amount = Number(String(d.amount || "").replace(",", "."));
  const amountCents = Number.isFinite(amount) && amount > 0 ? toCents(amount) : 0;

  const ref = newOrderRef();
  const items = encodeItems([{ id: product.id, qty }]);
  const region = country === "IE" ? "IE" : normalizeRegion(STORE.europeCountries.includes(country) ? "EUROPE" : "WORLD");
  const livemode = /^(sk|rk)_live_/.test(String(env.STRIPE_SECRET_KEY || "").trim());

  try {
    await stripe(env, "POST", "/v1/customers", {
      name, ...(email ? { email } : {}), ...(phone ? { phone } : {}), address,
      shipping: { name, ...(phone ? { phone } : {}), address },
      description: `Manual order ${ref}, paid by ${paidVia}`,
      metadata: {
        order_ref: ref, items, region, source: "manual", paid_via: paidVia,
        ...(amountCents ? { amount_cents: String(amountCents) } : {}),
        ...(d.note ? { note: clean(d.note, 400) } : {}),
      },
    });
  } catch (e) {
    console.error("Manual order error:", e.message);
    return json({ error: "Couldn't save the order: " + e.message }, 502);
  }

  const order = {
    ref, created: new Date(), livemode, region, items: decodeItems(items), currency: STORE.currency,
    subtotal: amountCents, shippingCost: 0, discount: 0, total: amountCents,
    email, phone, name, address, registeredPost: false, manual: true, paidVia,
  };
  const fromIreland = shipsFromIreland(region);
  const agents = splitEmails(env.AGENT_EMAIL);
  const owner = splitEmails(env.OWNER_EMAIL);
  const sent = [];
  try {
    if (!fromIreland && agents.length) {
      await sendEmail(env, { to: agents, ...agentEmail(order, await shipLink(env, ref, "agent")), replyTo: owner[0] });
      sent.push("agent");
    }
    if (owner.length) {
      await sendEmail(env, { to: owner, ...ownerEmail(order, await shipLink(env, ref, fromIreland ? "standard" : "agent"), fromIreland) });
      sent.push("you");
    }
  } catch (e) {
    console.error("Manual order email error:", e.message);
    return json({ ok: true, ref, message: `Order ${ref} is saved, but an email failed to send (${e.message}). Please forward the details to your agent yourself.` });
  }
  const who = sent.includes("agent") ? "Your agent has been emailed the address and a tracking button." : "You've been emailed a “Mark as posted” button.";
  return json({ ok: true, ref, message: `Order ${ref} added. ${who}` });
}

