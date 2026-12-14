import { findProduct } from "../public/assets/js/store-config.js";
import { esc, money, countryName, layout } from "./email.js";
import { hmacHex, timingSafeEqual } from "./stripe.js";

// ---------- One-tap "mark as shipped" links in the order emails ----------
// Each link carries a key that only works for its own order. It is derived
// from ADMIN_PASSWORD, so changing that password also cancels old links.
export async function shipKey(env, ref) {
  const secret = String(env.ADMIN_PASSWORD || "").trim();
  if (!secret) return "";
  return (await hmacHex(secret, `ship:${ref}`)).slice(0, 32);
}

export async function shipKeyValid(env, ref, key) {
  const expected = await shipKey(env, ref);
  return Boolean(expected) && timingSafeEqual(String(key || ""), expected);
}

// mode: "standard" (An Post, no tracking), "registered" (An Post) or "agent".
export async function shipLink(env, ref, mode) {
  const key = await shipKey(env, ref);
  if (!key) return "";
  const site = (env.SITE_URL || "https://roshyshop.com").replace(/\/$/, "");
  return `${site}/admin/ship?order=${encodeURIComponent(ref)}&key=${key}&mode=${mode}`;
}

const button = (href, label) =>
  `<p style="margin:22px 0 6px"><a href="${esc(href)}" style="display:inline-block;background:#141211;color:#fff;text-decoration:none;padding:13px 26px;border-radius:999px;font-weight:600">${label}</a></p>`;

// Items are stored on the Stripe session as "magnetic-lashes:2,other-id:1"
export function encodeItems(lines) {
  return lines.map((l) => `${l.id}:${l.qty}`).join(",");
}

export function decodeItems(str) {
  return String(str || "")
    .split(",")
    .map((pair) => {
      const [id, qty] = pair.split(":");
      const p = findProduct(id);
      return { id, qty: Number(qty) || 0, name: p ? p.name : id, sku: p ? p.sku : "" };
    })
    .filter((l) => l.id && l.qty > 0);
}

// Pulls everything we need out of a Stripe Checkout Session,
// whichever Stripe API version the webhook is using.
export function normalizeOrder(session) {
  const cd = session.customer_details || {};
  const ship = session.collected_information?.shipping_details || session.shipping_details || session.shipping || {};
  const addr = ship.address || cd.address || {};
  return {
    ref: session.metadata?.order_ref || session.id,
    sessionId: session.id,
    paymentIntent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
    created: new Date((session.created || Date.now() / 1000) * 1000),
    livemode: !!session.livemode,
    region: session.metadata?.region || "",
    items: decodeItems(session.metadata?.items),
    currency: session.currency || "eur",
    subtotal: session.amount_subtotal,
    shippingCost: session.shipping_cost?.amount_total ?? session.total_details?.amount_shipping ?? 0,
    registeredPost: Boolean(session.metadata?.registered_cents) &&
      (session.shipping_cost?.amount_total ?? session.total_details?.amount_shipping) === Number(session.metadata.registered_cents),
    discount: session.total_details?.amount_discount || 0,
    total: session.amount_total,
    email: cd.email || "",
    phone: cd.phone || "",
    name: ship.name || cd.name || "",
    address: {
      line1: addr.line1 || "",
      line2: addr.line2 || "",
      city: addr.city || "",
      state: addr.state || "",
      postal_code: addr.postal_code || "",
      country: addr.country || "",
    },
  };
}

export function addressLines(o) {
  const a = o.address;
  return [
    o.name,
    a.line1,
    a.line2,
    [a.city, a.state].filter(Boolean).join(", "),
    a.postal_code,
    `${countryName(a.country, "en")} (${a.country})`,
  ].filter((s) => s && s.trim());
}

const dateStr = (d) => d.toISOString().replace("T", " ").slice(0, 16) + " UTC";

// ---------- Email to the fulfilment agent (English + Chinese, no prices) ----------
export function agentEmail(o, link = "") {
  const testTag = o.livemode ? "" : "[TEST 测试] ";
  const subject = `${testTag}New order 新订单 ${o.ref} — ${o.items.reduce((n, i) => n + i.qty, 0)} item(s) to ${o.address.country}`;
  const lines = addressLines(o);
  const zhCountry = countryName(o.address.country, "zh");
  const itemsRows = o.items
    .map((i) => `<tr><td style="padding:8px;border-bottom:1px solid #eee">${esc(i.name)}</td><td style="padding:8px;border-bottom:1px solid #eee">${esc(i.sku)}</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:center;font-size:18px"><strong>${i.qty}</strong></td></tr>`)
    .join("");
  const html = layout(`New order 新订单 <span style="font-family:monospace">${esc(o.ref)}</span>`, `
<p style="margin:0 0 16px;color:#736a63">${esc(dateStr(o.created))}</p>
<h2 style="font-size:15px;margin:0 0 8px">Items 商品</h2>
<table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:22px">
<tr style="background:#f4ece3"><th style="padding:8px;text-align:left">Product 产品</th><th style="padding:8px;text-align:left">SKU</th><th style="padding:8px">Qty 数量</th></tr>
${itemsRows}
</table>
${o.registeredPost ? `<p style="background:#fff3cd;border-radius:10px;padding:10px 14px;margin:0 0 16px"><strong>Send by REGISTERED post (tracked) 挂号信寄送</strong></p>` : ""}
<h2 style="font-size:15px;margin:0 0 8px">Ship to 收件地址 (${esc(zhCountry)})</h2>
<div style="background:#f8f5f0;border:1px solid #e7ded3;border-radius:10px;padding:14px 16px;font-family:Menlo,Consolas,monospace;font-size:14px;line-height:1.6">
${lines.map(esc).join("<br>")}
</div>
<table style="font-size:14px;margin-top:14px">
<tr><td style="padding:4px 12px 4px 0;color:#736a63">Name 姓名</td><td><strong>${esc(o.name)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">Phone 电话</td><td><strong>${esc(o.phone || "—")}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">Address 1 地址1</td><td>${esc(o.address.line1)}</td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">Address 2 地址2</td><td>${esc(o.address.line2 || "—")}</td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">City 城市</td><td>${esc(o.address.city)}</td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">County/State 州/郡</td><td>${esc(o.address.state || "—")}</td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">Postcode 邮编</td><td>${esc(o.address.postal_code || "—")}</td></tr>
<tr><td style="padding:4px 12px 4px 0;color:#736a63">Country 国家</td><td>${esc(countryName(o.address.country))} / ${esc(zhCountry)} (${esc(o.address.country)})</td></tr>
</table>
${link
  ? `${button(link, "Add tracking number 填写物流单号")}<p style="font-size:13px;color:#736a63;margin:0">When shipped, tap the button and paste the tracking number. The customer is emailed automatically.<br>发货后，点击按钮并粘贴物流单号，系统会自动通知客户。</p>`
  : `<p style="margin-top:22px;font-size:13px;color:#736a63">This order is shipped from Ireland. 此订单从爱尔兰发货。</p>`}`);
  const text = [
    `NEW ORDER 新订单 ${o.ref}`,
    dateStr(o.created),
    "",
    "ITEMS 商品:",
    ...o.items.map((i) => `- ${i.name} (SKU ${i.sku}) x ${i.qty}`),
    "",
    ...(o.registeredPost ? ["SEND BY REGISTERED POST (tracked) 挂号信寄送", ""] : []),
    "SHIP TO 收件地址:",
    ...addressLines(o),
    `Phone 电话: ${o.phone || "-"}`,
    ...(link ? ["", `When shipped, add the tracking number here 发货后在此填写物流单号: ${link}`] : []),
  ].join("\n");
  return { subject, html, text };
}

// ---------- Email to the shop owner (full details with money) ----------
export function ownerEmail(o, link = "", shipsFromIreland = false) {
  const testTag = o.livemode ? "" : "[TEST] ";
  const subject = o.manual
    ? `${testTag}Manual Roshy order ${o.ref} — paid by ${o.paidVia}`
    : `${testTag}New Roshy order ${o.ref} — ${money(o.total, o.currency)}`;
  const items = o.items.map((i) => `<li>${esc(i.name)} × ${i.qty}</li>`).join("");
  const dash = o.manual ? "" : `https://dashboard.stripe.com/${o.livemode ? "" : "test/"}payments/${esc(o.paymentIntent || "")}`;
  const html = layout(`${o.manual ? "Manual order" : "New order"} ${esc(o.ref)}`, `
<ul style="padding-left:18px;margin:0 0 16px">${items}</ul>
${o.manual ? `<p style="background:#f8f5f0;border-radius:10px;padding:12px 14px;margin:0 0 18px">Paid outside the website: <strong>${esc(o.paidVia)}</strong>${o.total ? ` · ${money(o.total, o.currency)}` : ""}</p>` : `<table style="font-size:14px;width:100%;margin-bottom:18px">
<tr><td>Subtotal</td><td style="text-align:right">${money(o.subtotal, o.currency)}</td></tr>
${o.discount ? `<tr><td>Discount</td><td style="text-align:right">−${money(o.discount, o.currency)}</td></tr>` : ""}
<tr><td>Shipping${o.registeredPost ? " (registered post)" : ""}</td><td style="text-align:right">${o.shippingCost ? money(o.shippingCost, o.currency) : "Free"}</td></tr>
<tr><td><strong>Total paid</strong></td><td style="text-align:right"><strong>${money(o.total, o.currency)}</strong></td></tr>
</table>`}
<p style="margin:0 0 6px"><strong>Customer:</strong> ${esc(o.name)} · ${esc(o.email || "no email")} · ${esc(o.phone || "no phone")}</p>
<p style="margin:0 0 16px"><strong>Ship to:</strong><br>${addressLines(o).map(esc).join("<br>")}</p>
${dash ? `<p style="margin:0"><a href="${dash}" style="color:#8c6a2f">Open in Stripe →</a></p>` : ""}
${shipsFromIreland && link
  ? `${button(link, o.registeredPost ? "📦 Add registered post tracking" : "✅ Mark as posted")}<p style="font-size:13px;color:#736a63;margin:0">${o.registeredPost
      ? "After posting, tap the button and type the tracking number from your An Post receipt. The customer is emailed automatically."
      : "After posting, tap the button and confirm. The customer is emailed that their order is on its way."}</p>`
  : `<p style="font-size:13px;color:#736a63">Your agent has been emailed the shipping details and a button to add the tracking number.${link ? ` <a href="${esc(link)}" style="color:#8c6a2f">Add it yourself</a>` : ""}</p>`}`);
  const text = `${o.manual ? `Manual order ${o.ref}\nPaid by ${o.paidVia}` : `New order ${o.ref}\nTotal ${money(o.total, o.currency)}`}${o.registeredPost ? "\nSend by REGISTERED post" : ""}\n${o.items.map((i) => `${i.name} x ${i.qty}`).join("\n")}\n\nShip to:\n${addressLines(o).join("\n")}\n${o.email} ${o.phone}\n\n${dash}${link ? `\n\nMark as shipped: ${link}` : ""}`;
  return { subject, html, text };
}

// ---------- "Your order has shipped" email to the customer ----------
export function trackingUrl(carrier, number) {
  const n = encodeURIComponent(number);
  switch (carrier) {
    case "An Post":
    case "An Post Registered": return `https://www.anpost.com/Post-Parcels/Track/History?item=${n}`;
    case "DHL": return `https://www.dhl.com/ie-en/home/tracking.html?tracking-id=${n}`;
    default: return `https://t.17track.net/en#nums=${n}`;
  }
}

export function shippedEmail({ ref, name, carrier, number, url }) {
  const first = String(name || "").split(" ")[0];
  const tracked = Boolean(number);
  const subject = `Your Roshy order ${ref} is on its way`;
  const html = layout("Your order is on its way", `
<p>Hi ${esc(first || "there")},</p>
<p>Good news — your order <strong>${esc(ref)}</strong> has shipped.</p>
${tracked ? `<p style="background:#f8f5f0;border-radius:10px;padding:14px 16px">
Carrier: <strong>${esc(carrier)}</strong><br>Tracking number: <strong style="font-family:Menlo,Consolas,monospace">${esc(number)}</strong></p>
<p><a href="${esc(url)}" style="display:inline-block;background:#141211;color:#fff;text-decoration:none;padding:12px 24px;border-radius:999px">Track your parcel</a></p>
<p style="font-size:14px;color:#736a63">Tracking can take 1–3 days to show updates. While you wait, here's <a href="https://roshyshop.com/pages/how-to-use" style="color:#8c6a2f">how to apply your lashes</a>.</p>` : `<p style="background:#f8f5f0;border-radius:10px;padding:14px 16px">It was posted today with <strong>An Post standard post</strong>, which doesn't have tracking. It usually arrives within 1–2 working days.</p>
<p style="font-size:14px;color:#736a63">While you wait, here's <a href="https://roshyshop.com/pages/how-to-use" style="color:#8c6a2f">how to apply your lashes</a>.</p>`}
<p>Thank you for shopping with Roshy!<br>— Rasha</p>`);
  const sent = tracked
    ? `Carrier: ${carrier}\nTracking number: ${number}\nTrack it: ${url}`
    : "It was posted today with An Post standard post, which doesn't have tracking. It usually arrives within 1-2 working days.";
  const text = `Hi ${first || "there"},\n\nYour Roshy order ${ref} has shipped.\n${sent}\n\nThank you for shopping with Roshy!\nRasha`;
  return { subject, html, text };
}
