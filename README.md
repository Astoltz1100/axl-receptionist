# Axl Agency

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Astoltz1100/axl-receptionist)

An AI receptionist for small businesses:

- **Takes phone calls**: answers questions about your services, hours and policies, 24/7 (Twilio voice, plus a browser test-call simulator with optional voice in/out).
- **Handles booking**: checks real availability from your opening hours and existing appointments, and books during the call. No double-booking.
- **Chases leads**: every caller becomes a lead. The AI writes personal follow-ups and sends them by SMS on a schedule (every N days, up to 4 times). Leads that never reply are marked lost.
- **Monthly report**: calls, leads, conversion, bookings and follow-ups, with a daily chart and an AI-written summary and recommendations. Generated on demand, and automatically for the previous month on the 1st. Printable to PDF.
- **Public preview**: logged-out visitors see a full dashboard filled with a sample business, plus the pricing plans. Clicking anything on that page opens a small sign-up window, where they pick a plan and create an account.
- **Three monthly plans**: Starter ($49, 100 calls), Growth ($129, 500 calls, automatic lead chasing) and Pro ($299, 2,000 calls). Set in `plans.js`. The plan is chosen at sign-up; usage is shown against the call allowance (displayed, not enforced).
- **Stripe billing**: after sign-up the customer pays through Stripe Checkout. Until the subscription is active, the dashboard shows a "choose a plan" screen and the receptionist, phone line and lead chasing are switched off. Customers change plan in Settings (prorated) and use **Manage billing** (Stripe Customer Portal) to update their card, see invoices or cancel. Webhooks keep the status in sync.
- **Accounts**: sign up, log in and log out. Passwords are hashed with scrypt, and sessions use httpOnly cookies. Each account has its own business.

## Run it

Requires Node.js 22.5+ (uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env   # add your ANTHROPIC_API_KEY
npm start              # http://localhost:3000
```

Without `ANTHROPIC_API_KEY`, the app runs in **demo mode** with a simple scripted receptionist, so you can click through everything. With a key, calls, follow-up drafting and reports are handled by Claude (`claude-opus-5-5`, with server-side refusal fallback turned on).

## Take payments (Stripe)

1. In the Stripe dashboard, copy your secret key into `STRIPE_SECRET_KEY` (use a `sk_test_...` key while testing).
2. Add a webhook endpoint: **Developers → Webhooks → Add endpoint** with URL `{PUBLIC_URL}/stripe/webhook` and these events:
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.payment_failed`.
   Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Turn on the **Customer Portal** (Settings → Billing → Customer portal) so the "Manage billing" button works.
4. Optional: set `STRIPE_TRIAL_DAYS=14` for a free trial.

You don't need to create products: the first checkout creates a Stripe product and monthly price for each plan in `plans.js` (found again later by lookup key). If you change a price in `plans.js`, a new Stripe price is created for new sign-ups; existing subscribers keep their current price.

To test locally, use the Stripe CLI: `stripe listen --forward-to localhost:3000/stripe/webhook` and the test card `4242 4242 4242 4242`.

Without `STRIPE_SECRET_KEY`, billing is switched off and anyone can pick any plan for free.

## Connect a real phone number (Twilio)

1. Buy a number in Twilio and set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `PUBLIC_URL` in `.env`.
2. Enter the number in **Settings → Phone line**.
3. In the Twilio console, for that number set:
   - *A call comes in* → `POST {PUBLIC_URL}/twilio/voice`
   - *Call status changes* → `POST {PUBLIC_URL}/twilio/status`

The same number is used to send SMS follow-ups. Email follow-ups are only logged on the lead for now; they aren't sent.

For local testing, expose the server with a tunnel (e.g. `ngrok http 3000`) and use that URL as `PUBLIC_URL`.

## Layout

| File | What it does |
|---|---|
| `server.js` | Express API, Twilio webhooks, and the hourly auto-chase and monthly report jobs |
| `auth.js` | Sign-up, login and sessions |
| `agent.js` | Claude phone agent (tool use: check availability, book, save lead, end call), follow-up drafting, report writing, and the demo-mode agent |
| `scheduling.js` | Opening hours, free slots and bookings |
| `reports.js` | Monthly statistics |
| `plans.js` | The three monthly plans (prices, call allowance, features) |
| `billing.js` | Stripe Checkout, Customer Portal, plan changes and webhooks |
| `db.js` | SQLite schema (`data/app.db`) |
| `public/` | Single-page front end (vanilla JS) |
| `demo/` | Builds the offline one-file demo (`node demo/build.mjs`) |
