// Stripe subscriptions: Checkout for sign-up, Customer Portal for card/cancel, webhooks to keep status in sync.
import express from "express";
import Stripe from "stripe";
import { db, getBusiness } from "./db.js";
import { PLANS, getPlan } from "./plans.js";

export const BILLING_ENABLED = Boolean(process.env.STRIPE_SECRET_KEY);
const stripe = BILLING_ENABLED
  ? new Stripe(process.env.STRIPE_SECRET_KEY, process.env.STRIPE_API_HOST
    ? { host: process.env.STRIPE_API_HOST, port: process.env.STRIPE_API_PORT, protocol: process.env.STRIPE_API_PROTOCOL || "https" } // for local testing only
    : undefined)
  : null;
const TRIAL_DAYS = Number(process.env.STRIPE_TRIAL_DAYS || 0);
// past_due keeps working while Stripe retries the card.
const ACTIVE = ["active", "trialing", "past_due"];

/** True when the business may use the receptionist (always true when billing is off). */
export function hasActiveSubscription(business) {
  return !BILLING_ENABLED || ACTIVE.includes(business.subscription_status);
}

export function billingInfo(business) {
  return {
    enabled: BILLING_ENABLED,
    status: business.subscription_status,
    active: hasActiveSubscription(business),
    currentPeriodEnd: business.current_period_end,
    cancelAtPeriodEnd: Boolean(business.cancel_at_period_end),
    trialDays: TRIAL_DAYS,
  };
}

// One Stripe Price per plan, found by lookup key. Created automatically the first time,
// so you don't have to copy price IDs. To change a price, create a new Price in Stripe
// with the same lookup key and "transfer lookup key" ticked (or update plans.js).
const priceCache = new Map();
async function priceFor(planId) {
  const plan = getPlan(planId);
  const key = `axl_${plan.id}_monthly_${plan.price}`;
  if (priceCache.has(key)) return priceCache.get(key);
  const found = await stripe.prices.list({ lookup_keys: [key], active: true, limit: 1 });
  let price = found.data[0];
  if (!price) {
    const product = await stripe.products.create({ name: `Axl Agency ${plan.name}`, description: plan.features.join(" · "), metadata: { plan: plan.id } });
    price = await stripe.prices.create({
      product: product.id, unit_amount: plan.price * 100, currency: "usd",
      recurring: { interval: "month" }, lookup_key: key, metadata: { plan: plan.id },
    });
  }
  priceCache.set(key, price.id);
  return price.id;
}

async function planForPrice(priceId) {
  for (const p of PLANS) if ((await priceFor(p.id)) === priceId) return p.id;
  return null;
}

async function ensureCustomer(business, user) {
  if (business.stripe_customer_id) return business.stripe_customer_id;
  const customer = await stripe.customers.create({
    email: user.email, name: business.name, metadata: { business_id: String(business.id) },
  });
  await db.prepare("UPDATE businesses SET stripe_customer_id = ? WHERE id = ?").run(customer.id, business.id);
  return customer.id;
}

function baseUrl(req) {
  return process.env.PUBLIC_URL || process.env.URL || `${req.protocol}://${req.get("host")}`;
}

/** Copy a Stripe subscription's state onto the business row. */
async function syncSubscription(sub) {
  const businessId = Number(sub.metadata?.business_id) ||
    (await db.prepare("SELECT id FROM businesses WHERE stripe_customer_id = ?").get(sub.customer))?.id;
  if (!businessId) return;
  const item = sub.items?.data?.[0];
  // The lookup key names the plan, so subscribers on an older price are still recognised after a price change.
  const plan = item ? (item.price.lookup_key?.match(/^axl_([a-z]+)_monthly_/)?.[1] || await planForPrice(item.price.id)) : null;
  const periodEnd = item?.current_period_end ?? sub.current_period_end;
  await db.prepare(`UPDATE businesses SET stripe_subscription_id = ?, subscription_status = ?, current_period_end = ?,
              cancel_at_period_end = ?, plan = COALESCE(?, plan) WHERE id = ?`).run(
    sub.id, sub.status, periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    sub.cancel_at_period_end ? 1 : 0, plan, businessId,
  );
}

/** Webhook route. Must be registered before express.json() so the raw body is available. */
export function registerBillingWebhook(app) {
  app.post("/stripe/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    if (!BILLING_ENABLED) return res.sendStatus(404);
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.get("stripe-signature") || "", process.env.STRIPE_WEBHOOK_SECRET || "");
    } catch (e) {
      console.error("Stripe webhook signature check failed:", e.message);
      return res.status(400).send("Bad signature");
    }
    try {
      const obj = event.data.object;
      switch (event.type) {
        case "checkout.session.completed":
          if (obj.mode === "subscription" && obj.subscription) {
            await syncSubscription(await stripe.subscriptions.retrieve(obj.subscription));
          }
          break;
        case "customer.subscription.created":
        case "customer.subscription.updated":
        case "customer.subscription.deleted":
        case "customer.subscription.paused":
        case "customer.subscription.resumed":
          await syncSubscription(obj);
          break;
        case "invoice.payment_failed":
          console.warn(`Payment failed for customer ${obj.customer}`);
          break;
      }
      res.json({ received: true });
    } catch (e) {
      console.error("Stripe webhook handling failed:", e);
      res.status(500).send("Webhook error");
    }
  });
}

export function registerBillingRoutes(app, requireAuth, wrap) {
  // Start a subscription: returns a Stripe Checkout URL.
  app.post("/api/billing/checkout", requireAuth, wrap(async (req, res) => {
    if (!BILLING_ENABLED) return res.status(400).json({ error: "Billing is not set up on this server." });
    const plan = req.body?.plan || req.business.plan;
    if (!PLANS.some((p) => p.id === plan)) return res.status(400).json({ error: "Unknown plan." });
    if (ACTIVE.includes(req.business.subscription_status)) return res.status(400).json({ error: "You already have an active subscription." });
    await db.prepare("UPDATE businesses SET plan = ? WHERE id = ?").run(plan, req.business.id);
    const customer = await ensureCustomer(req.business, req.user);
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: String(req.business.id),
      line_items: [{ price: await priceFor(plan), quantity: 1 }],
      subscription_data: { metadata: { business_id: String(req.business.id) }, ...(TRIAL_DAYS ? { trial_period_days: TRIAL_DAYS } : {}) },
      allow_promotion_codes: true,
      success_url: `${baseUrl(req)}/#/app/settings?welcome=1&checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl(req)}/#/app?checkout=cancelled`,
    });
    res.json({ url: session.url });
  }));

  // After returning from Checkout, confirm straight away instead of waiting for the webhook.
  app.post("/api/billing/confirm", requireAuth, wrap(async (req, res) => {
    if (!BILLING_ENABLED || !req.body?.sessionId) return res.json({ ok: true });
    const session = await stripe.checkout.sessions.retrieve(req.body.sessionId);
    if (session.customer !== req.business.stripe_customer_id) return res.status(403).json({ error: "Not your checkout session." });
    if (session.subscription) await syncSubscription(await stripe.subscriptions.retrieve(session.subscription));
    res.json({ ok: true });
  }));

  // Change plan on an existing subscription (prorated).
  app.post("/api/billing/change-plan", requireAuth, wrap(async (req, res) => {
    const plan = req.body?.plan;
    if (!PLANS.some((p) => p.id === plan)) return res.status(400).json({ error: "Unknown plan." });
    if (!BILLING_ENABLED) {
      await db.prepare("UPDATE businesses SET plan = ? WHERE id = ?").run(plan, req.business.id);
      return res.json({ ok: true });
    }
    if (!req.business.stripe_subscription_id || !ACTIVE.includes(req.business.subscription_status)) {
      return res.status(400).json({ error: "Start a subscription first." });
    }
    const sub = await stripe.subscriptions.retrieve(req.business.stripe_subscription_id);
    const updated = await stripe.subscriptions.update(sub.id, {
      items: [{ id: sub.items.data[0].id, price: await priceFor(plan) }],
      proration_behavior: "create_prorations",
    });
    await syncSubscription(updated);
    res.json({ ok: true });
  }));

  // Stripe Customer Portal: update card, see invoices, cancel.
  app.post("/api/billing/portal", requireAuth, wrap(async (req, res) => {
    if (!BILLING_ENABLED) return res.status(400).json({ error: "Billing is not set up on this server." });
    const customer = await ensureCustomer(req.business, req.user);
    const session = await stripe.billingPortal.sessions.create({ customer, return_url: `${baseUrl(req)}/#/app/settings` });
    res.json({ url: session.url });
  }));
}

/** Express middleware: block receptionist features until the subscription is active. */
export function requireSubscription(req, res, next) {
  if (hasActiveSubscription(req.business)) return next();
  res.status(402).json({ error: "Your subscription isn't active. Choose a plan in Settings to switch the receptionist on." });
}
