// POST /api/ship — marks an order as shipped and emails the customer the tracking number.
// Used by the password-protected page at /admin/ship (for you or your agent).
import { stripe, json, timingSafeEqual } from "../../lib/stripe.js";
import { sendEmail, splitEmails } from "../../lib/email.js";
import { shippedEmail, trackingUrl, shipKeyValid } from "../../lib/orders.js";

const CARRIERS = ["YunExpress", "4PX", "Yanwen", "Cainiao", "China Post", "EMS", "DHL", "An Post Registered", "An Post Standard (no tracking)", "Other"];
const UNTRACKED = "An Post Standard (no tracking)";

export async function onRequestPost({ request, env }) {
  let d;
  try { d = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }

  const ref = String(d.ref || "").trim().toUpperCase();
  // Either the admin password, or the one-order key from an order email's button.
  const adminPassword = String(env.ADMIN_PASSWORD || "").trim();
  const byPassword = adminPassword && timingSafeEqual(String(d.password || "").trim(), adminPassword);
  const byKey = !byPassword && d.key && (await shipKeyValid(env, ref, d.key));
  if (!byPassword && !byKey) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: d.key ? "This link isn't valid any more. Use roshyshop.com/admin/ship with the password. 链接已失效。" : "Wrong password. 密码错误。" }, 401);
  }
  const number = String(d.number || "").trim().replace(/\s+/g, "");
  const carrier = CARRIERS.includes(d.carrier) ? d.carrier : "Other";
  if (!/^RS-\d{6}-[A-Z0-9]{4}$/.test(ref)) return json({ error: "Order number looks wrong (example: RS-261029-K7QM). 订单号格式错误。" }, 400);
  const untracked = carrier === UNTRACKED;
  if (!untracked && !/^[A-Za-z0-9-]{6,40}$/.test(number)) return json({ error: "Tracking number looks wrong. 物流单号格式错误。" }, 400);

  try {
    const found = await stripe(env, "GET", "/v1/payment_intents/search", { query: `metadata['order_ref']:'${ref}'` });
    const pi = found.data?.[0];
    // Orders paid outside the website (see /api/manual-order) are saved as a Stripe customer.
    let manual = null;
    if (!pi) {
      const c = await stripe(env, "GET", "/v1/customers/search", { query: `metadata['order_ref']:'${ref}'` });
      manual = c.data?.[0] || null;
      if (!manual) return json({ error: "Order not found (new orders can take a minute to appear). 未找到订单。" }, 404);
    } else if (pi.status !== "succeeded") return json({ error: "This order isn't paid. 此订单未付款。" }, 409);
    const meta = (pi || manual).metadata || {};
    if (meta.tracking_number && !d.resend) {
      return json({ error: `Already marked shipped (${meta.carrier || "tracking"} ${meta.tracking_number}). Tick “send again” to resend. 已发货。`, already: true }, 409);
    }

    let email, name;
    if (pi) {
      const sessions = await stripe(env, "GET", "/v1/checkout/sessions", { payment_intent: pi.id, limit: 1 });
      const s = sessions.data?.[0];
      email = s?.customer_details?.email;
      name = s?.customer_details?.name;
      if (!email) return json({ error: "No customer email on this order." }, 404);
    } else {
      email = manual.email;
      name = manual.name;
    }

    const url = untracked ? "" : trackingUrl(carrier, number);
    if (email) {
      const m = shippedEmail({ ref, name, carrier, number: untracked ? "" : number, url });
      await sendEmail(env, { to: [email], bcc: splitEmails(env.OWNER_EMAIL), replyTo: splitEmails(env.OWNER_EMAIL)[0], ...m });
    }

    await stripe(env, "POST", pi ? `/v1/payment_intents/${pi.id}` : `/v1/customers/${manual.id}`, {
      metadata: { tracking_number: untracked ? "untracked" : number, carrier, shipped_at: new Date().toISOString().slice(0, 16) },
    });
    if (!email) {
      return json({ ok: true, message: `Saved. This order has no customer email, so please send her the tracking yourself${url ? `: ${url}` : "."} 已保存，此订单没有客户邮箱，请自行告知客户。` });
    }
    const what = untracked ? "to say the order has been posted" : "the tracking link";
    return json({ ok: true, message: `Done — ${email.replace(/^(.{2}).*@/, "$1***@")} has been emailed ${what}. 已通知客户。` });
  } catch (e) {
    console.error("Ship error:", e.message);
    return json({ error: "Something went wrong: " + e.message }, 502);
  }
}
