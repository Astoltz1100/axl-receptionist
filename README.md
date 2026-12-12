# Axl Agency

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/Astoltz1100/axl-receptionist)

An AI receptionist for small businesses. It answers the phone, books appointments, follows up with leads by text, and sends a monthly report.

## How it works for a customer

1. They visit the site, see a sample dashboard and the three plans, and create an account.
2. They pay through Stripe, then fill in their business details in Settings and try a test call.
3. You (the owner) buy a phone number in Twilio and connect it to their account on the **Owner** page. One click points the number's calls and texts at this site.
4. The AI answers calls on that number 24/7, says it's an AI assistant, answers questions, books appointments and saves every caller as a lead.
5. Leads get follow-up texts (by hand on Starter, automatically on Growth and Pro). Anyone can reply STOP. A reply from a lead stops the automatic texts and flags the lead for the team.
6. On the 1st of each month a report for the previous month is written automatically.

**Plans** (in `plans.js`): Starter $297 (100 calls), Growth $597 (500 calls, automatic lead chasing), Pro $1,197 (2,000 calls). Only real phone calls count. Once a business uses its calls for the month, new calls are forwarded to the business's own phone number.

## Put it online (Netlify only)

Everything runs on Netlify: the website, the app (Netlify Functions), the database (Netlify Database) and the background jobs (a scheduled function every 10 minutes). `netlify.toml` holds the settings, so there's no build setup to do.

1. In Netlify: **Add new site → Import an existing project → GitHub**, pick `axl-receptionist`, and deploy.
2. The database is created automatically on the first deploy, and the tables in `netlify/database/migrations/` are applied on every deploy. Netlify Database uses your team's Netlify credits.
3. Add the settings below under **Project configuration → Environment variables**, then **Deploys → Trigger deploy**.
4. Open the site, create your own account with the email you put in `ADMIN_EMAILS`, and you'll see the **Owner** page.

To change the database later, add a new file to `netlify/database/migrations/` (never edit one that's already been deployed).

| Variable | What it's for |
|---|---|
| `ADMIN_EMAILS` | Your email (comma-separated for more people). Those accounts see the **Owner** page. |
| `SUPPORT_EMAIL` | Shown on the Terms and Privacy pages and the password reset screen |
| `PUBLIC_URL` | Optional. Your site's address if you use your own domain (otherwise detected automatically) |
| `ANTHROPIC_API_KEY` | The AI. Without it a simple scripted receptionist runs instead (only the owner sees a warning). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Payments (see below) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Phone calls and texts |
| `RESEND_API_KEY`, `EMAIL_FROM` | Password reset emails, through [Resend](https://resend.com). Without them, make reset links on the Owner page. |

Before taking real customers:

- **Texting rules (US):** register your Twilio number for A2P 10DLC in the Twilio console, or texts will be blocked.
- **Legal:** the Terms and Privacy pages (`#/terms`, `#/privacy`) are a starting template. Have them reviewed, especially for call recording, AI disclosure and texting laws where you operate.
- **Backups:** Netlify Database keeps snapshots; check the database page in your Netlify project.
- **Time limits:** Netlify Functions stop after about 10 seconds. Phone replies and follow-up drafts fit in that. If a monthly report's AI summary takes longer, the figures are saved straight away and the summary appears a few minutes later.
- Make a real test: sign up with a real card, connect a number, call it, text STOP to it, and cancel in Manage billing.

### Stripe

1. Copy your secret key into `STRIPE_SECRET_KEY` (`sk_test_...` while testing, `sk_live_...` to go live).
2. **Developers → Webhooks → Add endpoint**: URL `https://YOUR-SITE.netlify.app/stripe/webhook`, events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.payment_failed`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Turn on the **Customer Portal** (Settings → Billing → Customer portal).

Products and prices are created automatically from `plans.js` on the first checkout. Optional: `STRIPE_TRIAL_DAYS=14` for a free trial.

### Twilio

1. Put `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` on the server.
2. For each new customer, buy a number in Twilio, then paste it on the **Owner** page next to their business and press **Save**. The number's call, status and text webhooks are set for you.

Customers can keep their existing number by forwarding it to the receptionist's number.

## Run it locally

Requires Node.js 20+. Data is kept in `./data`.

```bash
npm install
cp .env.example .env
npm start              # http://localhost:3000
```

## Files

| File | What it does |
|---|---|
| `app.js` | API, Twilio call and text webhooks, and the background jobs (lead chasing, monthly reports) |
| `server.js` | Runs the app on your own computer (`npm start`) |
| `netlify/functions/` | `api.mjs` runs the app on Netlify; `jobs.mjs` runs the background jobs every 10 minutes |
| `netlify.toml` | Netlify settings |
| `auth.js` | Sign-up, login, password reset, rate limits |
| `owner.js` | Owner page: all customers, connect phone numbers, reset links |
| `agent.js` | The Claude phone agent, follow-up texts, report writing, and the scripted fallback |
| `billing.js` | Stripe Checkout, Customer Portal, plan changes and webhooks |
| `email.js` | Sends email through Resend |
| `scheduling.js` | Opening hours, free slots and bookings |
| `reports.js` | Monthly statistics |
| `plans.js` | The three plans |
| `db.js` | Postgres database (Netlify Database online, a local copy on your computer) |
| `netlify/database/migrations/` | The database tables |
| `public/` | The website (plain JavaScript, no build step) |
