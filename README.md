# Axl Agency

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Astoltz1100/axl-receptionist)

An AI receptionist for small businesses. It answers the phone, books appointments, follows up with leads by text, and sends a monthly report.

## How it works for a customer

1. They visit the site, see a sample dashboard and the three plans, and create an account.
2. They pay through Stripe, then fill in their business details in Settings and try a test call.
3. You (the owner) buy a phone number in Twilio and connect it to their account on the **Owner** page. One click points the number's calls and texts at this site.
4. The AI answers calls on that number 24/7, says it's an AI assistant, answers questions, books appointments and saves every caller as a lead.
5. Leads get follow-up texts (by hand on Starter, automatically on Growth and Pro). Anyone can reply STOP. A reply from a lead stops the automatic texts and flags the lead for the team.
6. On the 1st of each month a report for the previous month is written automatically.

**Plans** (in `plans.js`): Starter $297 (100 calls), Growth $597 (500 calls, automatic lead chasing), Pro $1,197 (2,000 calls). Only real phone calls count. Once a business uses its calls for the month, new calls are forwarded to the business's own phone number.

## Launch checklist

Set these on your host (Render: the service's **Environment** tab):

| Variable | What it's for |
|---|---|
| `PUBLIC_URL` | Your site's address, e.g. `https://axl-agency.onrender.com` |
| `ADMIN_EMAILS` | Your email (comma-separated for more people). Those accounts see the **Owner** page. |
| `SUPPORT_EMAIL` | Shown on the Terms and Privacy pages and the password reset screen |
| `ANTHROPIC_API_KEY` | The AI. Without it a simple scripted receptionist runs instead (only the owner sees a warning). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Payments (see below) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Phone calls and texts |
| `RESEND_API_KEY`, `EMAIL_FROM` | Password reset emails, through [Resend](https://resend.com). Without them, make reset links on the Owner page. |

Before taking real customers:

- **Texting rules (US):** register your Twilio number for A2P 10DLC in the Twilio console, or texts will be blocked.
- **Legal:** the Terms and Privacy pages (`#/terms`, `#/privacy`) are a starting template. Have them reviewed, especially for call recording, AI disclosure and texting laws where you operate.
- **Backups:** the database is one file on the disk (`/var/data/app.db` on Render). Turn on disk snapshots or copy it regularly.
- Make a real test: sign up with a real card, connect a number, call it, text STOP to it, and cancel in Manage billing.

### Stripe

1. Copy your secret key into `STRIPE_SECRET_KEY` (`sk_test_...` while testing, `sk_live_...` to go live).
2. **Developers → Webhooks → Add endpoint**: URL `{PUBLIC_URL}/stripe/webhook`, events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.payment_failed`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Turn on the **Customer Portal** (Settings → Billing → Customer portal).

Products and prices are created automatically from `plans.js` on the first checkout. Optional: `STRIPE_TRIAL_DAYS=14` for a free trial.

### Twilio

1. Put `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` on the server.
2. For each new customer, buy a number in Twilio, then paste it on the **Owner** page next to their business and press **Save**. The number's call, status and text webhooks are set for you.

Customers can keep their existing number by forwarding it to the receptionist's number.

## Run it locally

Requires Node.js 22.5+ (uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env
npm start              # http://localhost:3000
```

## Files

| File | What it does |
|---|---|
| `server.js` | API, Twilio call and text webhooks, the hourly lead chasing and monthly report jobs |
| `auth.js` | Sign-up, login, password reset, rate limits |
| `owner.js` | Owner page: all customers, connect phone numbers, reset links |
| `agent.js` | The Claude phone agent, follow-up texts, report writing, and the scripted fallback |
| `billing.js` | Stripe Checkout, Customer Portal, plan changes and webhooks |
| `email.js` | Sends email through Resend |
| `scheduling.js` | Opening hours, free slots and bookings |
| `reports.js` | Monthly statistics |
| `plans.js` | The three plans |
| `db.js` | SQLite database |
| `public/` | The website (plain JavaScript, no build step) |
