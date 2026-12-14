// POST /api/ship-link — makes the one-tap "add tracking number" link for an order,
// so the owner can send it to the agent (e.g. for orders placed before the agent got buttons).
import { json, timingSafeEqual } from "../../lib/stripe.js";
import { shipLink } from "../../lib/orders.js";

export async function onRequestPost({ request, env }) {
  let d;
  try { d = await request.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const adminPassword = String(env.ADMIN_PASSWORD || "").trim();
  if (!adminPassword || !timingSafeEqual(String(d.password || "").trim(), adminPassword)) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: "Wrong password." }, 401);
  }
  const ref = String(d.ref || "").trim().toUpperCase();
  if (!/^RS-\d{6}-[A-Z0-9]{4}$/.test(ref)) return json({ error: "Order number looks wrong (example: RS-261029-K7QM)." }, 400);
  return json({ ok: true, link: await shipLink(env, ref, "agent") });
}
