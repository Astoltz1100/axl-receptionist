// Axl Agency — single-page app (vanilla JS, hash routing)

const $app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let me = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/auth")) { me = null; go("/login"); throw new Error("Please sign in."); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), 3000);
}

function modal(html, onMount) {
  const root = document.getElementById("modal-root");
  root.innerHTML = `<div class="modal-back"><div class="modal">${html}</div></div>`;
  const close = () => (root.innerHTML = "");
  root.querySelector(".modal-back").addEventListener("mousedown", (e) => { if (e.target.classList.contains("modal-back")) close(); });
  root.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
  onMount?.(root.querySelector(".modal"), close);
}

const go = (path) => { location.hash = "#" + path; };
const fmtSlot = (s) => new Date(s + ":00Z").toLocaleString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtTime = (s) => new Date(s + ":00Z").toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
const fmtDay = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
const fmtWhen = (s) => s ? new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z").toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const outcomeBadge = (o) => ({ booked: '<span class="badge ok">Booked</span>', lead_captured: '<span class="badge brand">Lead captured</span>', info: '<span class="badge">Info</span>', other: '<span class="badge">Other</span>' }[o] || '<span class="badge warn">In progress</span>');
const LEAD_STATUSES = ["new", "contacted", "qualified", "booked", "won", "lost"];
const statusClass = { new: "brand", contacted: "warn", qualified: "brand", booked: "ok", won: "ok", lost: "bad" };
const LOGO = `<span class="logo-mark">A</span> Axl Agency`;

// ===================================================================== public pages

let PLANS = [];
async function loadPlans() {
  if (!PLANS.length) PLANS = await fetch("/api/plans").then((r) => r.json()).catch(() => []);
  return PLANS;
}

function planPicker(selected = "growth") {
  return `<div class="plan-picker">${PLANS.map((p) => `
    <label class="plan-option ${p.id === selected ? "sel" : ""}">
      <input type="radio" name="plan" value="${p.id}" ${p.id === selected ? "checked" : ""}>
      <span class="plan-option-name">${p.name}${p.popular ? ' <span class="badge brand">Popular</span>' : ""}</span>
      <span class="plan-option-price">$${p.price.toLocaleString("en-US")}<small>/mo</small></span>
      <span class="small muted">${p.calls.toLocaleString()} calls</span>
    </label>`).join("")}</div>`;
}

function wirePlanPicker(root) {
  root.querySelectorAll(".plan-option input").forEach((i) => i.onchange = () => {
    root.querySelectorAll(".plan-option").forEach((o) => o.classList.toggle("sel", o.contains(i) && i.checked));
  });
}

function signupFields() {
  return `
    <div class="field"><label>Your name</label><input name="name" required autocomplete="name"></div>
    <div class="field"><label>Business name</label><input name="businessName" required autocomplete="organization"></div>
    <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
    <div class="field"><label>Password</label><input name="password" type="password" required minlength="8" autocomplete="new-password">
      <div class="small muted" style="margin-top:4px">At least 8 characters.</div></div>`;
}

async function submitSignup(form, errEl) {
  const btn = form.querySelector("button.primary"); btn.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(form));
    await api("/api/auth/signup", { body: data });
    me = null; await loadMe();
    if (me.billing.enabled && !me.billing.active) {
      btn.textContent = "Opening secure checkout…";
      return startCheckout(data.plan); // goes to Stripe, then back to Settings
    }
    document.getElementById("modal-root").innerHTML = "";
    go("/app/settings?welcome=1");
  } catch (err) { errEl.textContent = err.message; btn.disabled = false; }
}

function signupModal(plan) {
  modal(`
    <button class="modal-x" data-close aria-label="Close">×</button>
    <div class="logo" style="margin-bottom:10px">${LOGO}</div>
    <h2 style="margin-bottom:4px">Create your account to get started</h2>
    <p class="muted small" style="margin-top:0">Set up your AI receptionist in a few minutes. Pick a plan:</p>
    <form id="signup-modal">
      ${planPicker(plan)}
      ${signupFields()}
      <div class="error" id="e"></div>
      <button class="btn primary lg" style="width:100%">Create account</button>
      <p class="small muted" style="text-align:center;margin:10px 0 0">By creating an account you agree to our <a href="#/terms" data-allow target="_blank">Terms</a> and <a href="#/privacy" data-allow target="_blank">Privacy Policy</a>.</p>
      <div class="auth-alt">Already have an account? <a href="#/login" data-close>Log in</a></div>
    </form>`,
  (m) => {
    wirePlanPicker(m);
    const f = m.querySelector("form");
    f.onsubmit = (e) => { e.preventDefault(); submitSignup(f, m.querySelector("#e")); };
    m.querySelector("[name=name]").focus();
  });
}

function pricingSection() {
  return `
  <section class="pricing" id="pricing">
    <h2>Simple monthly plans</h2>
    <p class="muted">No setup fees. Change or cancel any time.</p>
    <div class="plans">${PLANS.map((p) => `
      <div class="plan-card ${p.popular ? "popular" : ""}" data-plan="${p.id}">
        ${p.popular ? '<div class="plan-flag">Most popular</div>' : ""}
        <h3>${p.name}</h3>
        <div class="plan-price">$${p.price.toLocaleString("en-US")}<span>/month</span></div>
        <p class="muted small">${p.tagline}</p>
        <ul>${p.features.map((f) => `<li>${f}</li>`).join("")}</ul>
        <button class="btn ${p.popular ? "primary" : ""}" style="width:100%">Choose ${p.name}</button>
      </div>`).join("")}</div>
  </section>`;
}

// Sample business shown to visitors who aren't signed in.
function sampleData() {
  const pad = (n) => String(n).padStart(2, "0");
  const day = (offset, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(h)}:${pad(m)}`; };
  return {
    upcoming: [["Hannah Moore", "Service visit", day(1, 9)], ["Ravi Patel", "Free estimate", day(1, 13)], ["Leo Martin", "Maintenance plan", day(2, 10, 30)], ["Sofia Rossi", "Emergency call-out", day(3, 15)]],
    calls: [
      ["Grace Liu booked a maintenance plan.", "booked", day(0, 10, 12)],
      ["Ben Okafor asked about pricing for a boiler service; saved as a lead.", "lead_captured", day(0, 9, 3)],
      ["Emma Novak booked a service visit for tomorrow at 9 AM.", "booked", day(-1, 16, 40)],
      ["Daniel Reyes asked about weekend hours.", "info", day(-1, 11, 25)],
      ["Chen Wei booked a free estimate.", "booked", day(-2, 14, 5)],
    ],
    leads: [["Ben Okafor", "Boiler service", "new", 0], ["Lucas Silva", "Free estimate", "contacted", 1], ["Aisha Bello", "Service visit", "booked", 1], ["Noah Kim", "Maintenance plan", "won", 2], ["James Carter", "Bathroom refit quote", "contacted", 2]],
    daily: Array.from({ length: 30 }, (_, i) => ({ day: `Day ${i + 1}`, calls: [3, 5, 2, 6, 4, 1, 0][i % 7] + (i % 5 === 0 ? 2 : 0), bookings: [1, 2, 1, 3, 2, 0, 0][i % 7] })),
  };
}

async function previewPage() {
  await loadPlans();
  const s = sampleData();
  const links = NAV.map(([k, i, l]) => `<a class="nav-link ${k === "overview" ? "active" : ""}" href="#/">${i} ${l}</a>`).join("");
  $app.innerHTML = `
  <div class="preview-top">
    <div class="logo">${LOGO}</div>
    <div class="preview-top-msg">Your AI receptionist: answers calls, chases leads, books appointments and reports every month.</div>
    <div style="display:flex;gap:8px"><a class="btn sm" href="#/login" data-allow>Log in</a><button class="btn primary sm">Create account</button></div>
  </div>
  <div class="shell preview">
    <aside class="sidebar">
      <div class="logo">${LOGO}</div>
      ${links}
      <div class="spacer"></div>
      <div class="who"><div><strong>Sunrise Plumbing</strong></div><div class="muted">Sample business</div></div>
    </aside>
    <nav class="mobile-nav">${links}</nav>
    <main class="main">
      <div class="page-head"><div><h1>Good morning, Alex</h1><div class="muted small">Here's what your receptionist handled for Sunrise Plumbing.</div></div>
        <button class="btn primary">📞 Try a test call</button></div>
      <div class="grid cols-4">
        ${stat("Calls this month", 86, "▲ 18% vs last month")}
        ${stat("New leads", 34, "62% converted")}
        ${stat("Bookings", 41, "37 booked by AI")}
        ${stat("Follow-ups sent", 58, "4 leads due today")}
      </div>
      <div class="grid cols-2" style="margin-top:16px">
        <div class="card"><h2>Upcoming appointments</h2>
          <div class="list">${s.upcoming.map(([n, sv, t]) => `<div class="list-item"><div class="grow"><strong>${n}</strong><div class="small muted">${sv}</div></div><span class="badge brand">${fmtSlot(t)}</span></div>`).join("")}</div></div>
        <div class="card"><h2>Recent calls</h2>
          <div class="list">${s.calls.map(([sum, o, t]) => `<div class="list-item"><div class="grow"><div>${sum}</div><div class="small muted">${fmtSlot(t)} · Phone call</div></div>${outcomeBadge(o)}</div>`).join("")}</div></div>
      </div>
      <div class="grid cols-2" style="margin-top:16px">
        <div class="card phone" style="height:auto">
          <div class="phone-head"><h2 style="margin:0">Live call</h2><span class="badge ok">On a call</span></div>
          <div class="chat" style="flex:none">
            <div class="bubble agent">Thanks for calling Sunrise Plumbing, this is Ava. How can I help?</div>
            <div class="bubble caller">Hi, my boiler is making a strange noise. Can someone come out this week?</div>
            <div class="bubble agent">I'm sorry to hear that. I have Thursday at 10 AM or Friday at 2 PM. Which works best?</div>
            <div class="bubble caller">Thursday at 10 is perfect.</div>
            <div class="bubble agent">Great, you're booked for Thursday at 10 AM. Can I take your name and number?</div>
          </div>
          <div class="composer"><input placeholder="Type what the caller says…"><button class="btn primary">Send</button></div>
        </div>
        <div class="card"><h2>Lead follow-up</h2>
          <div class="table-wrap"><table><thead><tr><th>Lead</th><th>Status</th><th>Follow-ups</th></tr></thead><tbody>
            ${s.leads.map(([n, i, st, c]) => `<tr><td><strong>${n}</strong><div class="small muted">${i}</div></td><td><span class="badge ${statusClass[st]}">${st}</span></td><td>${c} sent</td></tr>`).join("")}
          </tbody></table></div>
          <button class="btn" style="margin-top:10px">🎯 Chase due leads now</button></div>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="page-head" style="margin-bottom:8px"><h2 style="margin:0">Monthly report</h2><button class="btn sm">Generate report</button></div>
        <div class="legend"><span>Calls</span><span class="b2">Bookings</span></div>${chart(s.daily)}
        <div class="report-body"><h2>Summary</h2><p>Ava answered 86 calls this month, up 18% on last month, and booked 37 appointments without any staff time. Thursday is your busiest day.</p>
          <ul><li>62% of new leads turned into bookings.</li><li>4 leads are waiting for a follow-up today.</li><li>Consider adding Saturday morning hours: 9 callers asked for weekend slots.</li></ul></div>
      </div>
      ${pricingSection()}
      ${siteFooter()}
    </main>
  </div>`;

  // Any click on the page (except "Log in") opens the sign-up window.
  setPreviewGate((e) => {
    if (e.target.closest("[data-allow]")) return;
    e.preventDefault(); e.stopPropagation();
    signupModal(e.target.closest("[data-plan]")?.dataset.plan);
  });
}

let previewGate = null;
function setPreviewGate(fn) {
  if (previewGate) { $app.removeEventListener("click", previewGate, true); $app.removeEventListener("focusin", blurGate, true); }
  previewGate = fn;
  if (fn) { $app.addEventListener("click", fn, true); $app.addEventListener("focusin", blurGate, true); }
}
const blurGate = (e) => { if (!e.target.closest("[data-allow]")) e.target.blur?.(); };

async function authPage(mode) {
  const signup = mode === "signup";
  if (signup) await loadPlans();
  $app.innerHTML = `
  <div class="auth-wrap"><form class="auth-card ${signup ? "wide" : ""}" id="auth">
    <a class="logo" href="#/">${LOGO}</a>
    <h2>${signup ? "Create your account" : "Welcome back"}</h2>
    ${signup ? planPicker(new URLSearchParams(location.hash.split("?")[1]).get("plan") || "growth") + signupFields() : `
    <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
    <div class="field"><label>Password</label><input name="password" type="password" required autocomplete="current-password"></div>`}
    <div class="error" id="err"></div>
    <button class="btn primary lg">${signup ? "Create account" : "Log in"}</button>
    ${signup ? `<p class="small muted" style="text-align:center;margin:10px 0 0">By creating an account you agree to our <a href="#/terms" data-allow target="_blank">Terms</a> and <a href="#/privacy" data-allow target="_blank">Privacy Policy</a>.</p>` : '<div class="auth-alt" style="margin-top:10px"><a href="#/forgot">Forgot your password?</a></div>'}
    <div class="auth-alt">${signup ? 'Already have an account? <a href="#/login">Log in</a>' : 'New here? <a href="#/signup">Create an account</a>'}</div>
  </form></div>`;
  const form = document.getElementById("auth");
  const err = document.getElementById("err");
  if (signup) wirePlanPicker(form);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (signup) return submitSignup(form, err);
    const btn = form.querySelector("button"); btn.disabled = true;
    try { await api("/api/auth/login", { body: Object.fromEntries(new FormData(form)) }); me = null; go("/app"); }
    catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
}

let CONFIG = null;
async function loadConfig() { CONFIG ||= await api("/api/config").catch(() => ({ supportEmail: "" })); return CONFIG; }

const siteFooter = () => `<footer class="site-footer"><span>© ${new Date().getFullYear()} Axl Agency</span>
  <a href="#/terms" data-allow>Terms</a><a href="#/privacy" data-allow>Privacy</a><a href="#/login" data-allow>Log in</a></footer>`;

function forgotPage() {
  $app.innerHTML = `
  <div class="auth-wrap"><form class="auth-card" id="f">
    <a class="logo" href="#/">${LOGO}</a>
    <h2>Reset your password</h2>
    <p class="muted small" style="margin-top:0">Enter the email you signed up with and we'll send you a reset link.</p>
    <div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
    <div class="error" id="err"></div>
    <button class="btn primary lg">Send reset link</button>
    <div class="auth-alt"><a href="#/login">Back to log in</a></div>
  </form></div>`;
  const form = document.getElementById("f");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button"); btn.disabled = true;
    try {
      await api("/api/auth/forgot", { body: Object.fromEntries(new FormData(form)) });
      const cfg = await loadConfig();
      form.innerHTML = `<a class="logo" href="#/">${LOGO}</a><h2>Check your email</h2>
        <p class="muted">If there's an account for that address, a reset link is on its way. It works for one hour.</p>
        ${cfg.supportEmail ? `<p class="small muted">No email after a few minutes? Write to <a href="mailto:${esc(cfg.supportEmail)}">${esc(cfg.supportEmail)}</a>.</p>` : ""}
        <div class="auth-alt"><a href="#/login">Back to log in</a></div>`;
    } catch (ex) { document.getElementById("err").textContent = ex.message; btn.disabled = false; }
  };
}

function resetPage(params) {
  $app.innerHTML = `
  <div class="auth-wrap"><form class="auth-card" id="f">
    <a class="logo" href="#/">${LOGO}</a>
    <h2>Choose a new password</h2>
    <div class="field"><label>New password</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div>
    <div class="error" id="err"></div>
    <button class="btn primary lg">Save password</button>
  </form></div>`;
  const form = document.getElementById("f");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button"); btn.disabled = true;
    try { await api("/api/auth/reset", { body: { token: params.get("token"), password: form.password.value } }); me = null; toast("Password changed"); go("/app"); }
    catch (ex) { document.getElementById("err").textContent = ex.message; btn.disabled = false; }
  };
}

async function legalPage(kind) {
  const cfg = await loadConfig();
  const contact = cfg.supportEmail ? `<a href="mailto:${esc(cfg.supportEmail)}">${esc(cfg.supportEmail)}</a>` : "the email address on our website";
  const terms = `
    <h1>Terms of Service</h1>
    <p>These terms cover your use of Axl Agency ("we", "us"), an AI receptionist service for businesses. By creating an account you agree to them.</p>
    <h2>The service</h2>
    <p>Axl Agency answers your business's phone calls with an AI assistant, takes messages and bookings, follows up with leads by text message, and sends you monthly reports. The AI can make mistakes. Check bookings and lead details, and don't rely on the service for emergencies.</p>
    <h2>Your responsibilities</h2>
    <ul><li>Give accurate business details, hours and prices.</li>
    <li>Only add contacts who have agreed to hear from your business by text message, and follow the laws that apply to calls and texts where you operate (in the US, including the TCPA).</li>
    <li>Keep your password safe. You are responsible for activity on your account.</li>
    <li>Don't use the service for anything unlawful, deceptive or abusive.</li></ul>
    <h2>Plans and billing</h2>
    <p>Plans are billed monthly in advance by Stripe and renew automatically until cancelled. You can change or cancel your plan in Settings; a cancellation takes effect at the end of the paid month. Each plan includes a number of answered phone calls per month. Once that is used, calls are forwarded to your business phone number until the next month. Fees already paid are not refunded except where the law requires it.</p>
    <h2>Availability</h2>
    <p>We work to keep the service running but don't guarantee it will be uninterrupted or error-free. It relies on third parties for phone, texting, AI and payments.</p>
    <h2>Liability</h2>
    <p>To the extent the law allows, the service is provided "as is", and our total liability is limited to the fees you paid in the three months before a claim. We aren't liable for lost profits, missed calls, missed bookings or indirect losses.</p>
    <h2>Ending your account</h2>
    <p>You can stop using the service at any time. We may suspend accounts that break these terms or don't pay.</p>
    <h2>Changes and contact</h2>
    <p>We may update these terms and will tell you about important changes. Questions: ${contact}.</p>`;
  const privacy = `
    <h1>Privacy Policy</h1>
    <p>This policy explains what information Axl Agency collects and how it is used.</p>
    <h2>What we collect</h2>
    <ul><li><strong>Account details:</strong> your name, email and password (stored only as a secure hash).</li>
    <li><strong>Business details:</strong> what you enter in Settings, such as hours, services and FAQs.</li>
    <li><strong>Call and contact data:</strong> when someone calls or texts your business number, we keep their phone number, a transcript of the conversation, and any details they give, such as their name or the service they want.</li>
    <li><strong>Payment details:</strong> handled by Stripe. We never see or store full card numbers.</li></ul>
    <h2>How we use it</h2>
    <p>To answer calls for your business, book appointments, send follow-up texts you or your plan requests, write your monthly reports, bill you, and keep the service secure. We don't sell personal information.</p>
    <h2>Who we share it with</h2>
    <p>Only the providers that run the service: Twilio (calls and texts), Anthropic (the AI that understands and answers callers), Stripe (payments), our hosting provider, and our email provider. Each handles data only to provide its part of the service.</p>
    <h2>Text messages</h2>
    <p>Anyone can reply STOP to a text to stop receiving them, and START to opt back in.</p>
    <h2>Keeping and deleting data</h2>
    <p>We keep data while your account is open. Ask us to delete your account and data at ${contact}.</p>
    <h2>Contact</h2>
    <p>Questions about privacy: ${contact}.</p>`;
  $app.innerHTML = `<div class="legal"><a class="logo" href="#/">${LOGO}</a>
    <div class="card legal-body">${kind === "terms" ? terms : privacy}
    <p class="small muted">Last updated ${new Date(2026, 11, 12).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.</p></div>
    ${siteFooter()}</div>`;
  window.scrollTo(0, 0);
}

// ===================================================================== billing (Stripe)

async function startCheckout(plan) {
  const { url } = await api("/api/billing/checkout", { body: { plan } });
  location.href = url;
}

async function openPortal() {
  try { const { url } = await api("/api/billing/portal", { body: {} }); location.href = url; }
  catch (err) { toast(err.message); }
}

const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "";

function billingStatusText() {
  const b = me.billing;
  if (!b.enabled) return "Billing isn't connected on this server, so plan changes take effect straight away at no charge.";
  if (b.status === "trialing") return `Free trial. Your first payment is on ${fmtDate(b.currentPeriodEnd)}.`;
  if (b.status === "past_due") return "Your last payment failed. Update your card to keep your receptionist running.";
  if (b.cancelAtPeriodEnd) return `Cancelled. Your plan stays active until ${fmtDate(b.currentPeriodEnd)}.`;
  if (b.active) return `Renews on ${fmtDate(b.currentPeriodEnd)}. Plan changes are prorated.`;
  return "No active subscription. Choose a plan to switch your receptionist on.";
}

/** Shown in place of the app pages until the subscription is active. */
function paywallPage() {
  const page = shell("", `
    <div class="card paywall">
      <h1>Choose a plan to switch on your receptionist</h1>
      <p class="muted">${me.billing.status === "canceled" ? "Your subscription has ended." : "You're one step away."} Pick a plan below. Payment is handled securely by Stripe${me.billing.trialDays ? `, and your first ${me.billing.trialDays} days are free` : ""}.</p>
      <div id="pw-plans">${planPicker(me.business.plan)}</div>
      <div class="error" id="pw-e"></div>
      <button class="btn primary lg" id="pw-go">Continue to payment</button>
      <p class="small muted" style="margin-top:14px">You can still set up your business details in <a href="#/app/settings">Settings</a> while you decide.</p>
    </div>`);
  wirePlanPicker(page.querySelector("#pw-plans"));
  page.querySelector("#pw-go").onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = "Opening secure checkout…";
    try { await startCheckout(page.querySelector("#pw-plans input:checked").value); }
    catch (err) { page.querySelector("#pw-e").textContent = err.message; e.target.disabled = false; e.target.textContent = "Continue to payment"; }
  };
}

// ===================================================================== app shell

const NAV = [
  ["overview", "🏠", "Overview"], ["calls", "📞", "Calls"], ["leads", "🎯", "Leads"],
  ["bookings", "📅", "Bookings"], ["reports", "📊", "Reports"], ["settings", "⚙️", "Settings"],
];

function shell(active, content) {
  const nav = me.user.isOwner ? [...NAV, ["owner", "🛠️", "Owner"]] : NAV;
  const links = nav.map(([k, i, l]) => `<a class="nav-link ${k === active ? "active" : ""}" href="#/app/${k === "overview" ? "" : k}">${i} ${l}</a>`).join("");
  $app.innerHTML = `
  <div class="shell">
    <aside class="sidebar">
      <a class="logo" href="#/app">${LOGO}</a>
      ${links}
      <div class="spacer"></div>
      <div class="who"><div><strong>${esc(me.business.name)}</strong> <span class="badge brand">${esc(me.plan.name)}</span></div><div class="muted">${esc(me.user.email)}</div>
        <button class="btn sm" id="logout" style="margin-top:8px">Log out</button></div>
    </aside>
    <nav class="mobile-nav">${links}<button class="btn sm" id="logout-m">Log out</button></nav>
    <main class="main">
      ${me.billing.status === "past_due" ? `<div class="banner bad-banner">Your last payment failed. <a href="#" id="fix-card">Update your card</a> to keep your receptionist running.</div>` : ""}
      ${me.demoMode ? `<div class="banner">${me.demoMessage || `Demo mode: the receptionist is running a simple script because no <code>ANTHROPIC_API_KEY</code> is set on the server. Add one to switch on the Claude-powered agent.`}</div>` : ""}
      <div id="page">${content}</div>
    </main>
  </div>`;
  const logout = async () => { await api("/api/auth/logout", { body: {} }); me = null; go("/"); };
  document.getElementById("logout").onclick = logout;
  document.getElementById("logout-m").onclick = logout;
  const fix = document.getElementById("fix-card"); if (fix) fix.onclick = (e) => { e.preventDefault(); openPortal(); };
  return document.getElementById("page");
}

// ===================================================================== overview

async function overviewPage() {
  const page = shell("overview", `<div class="empty">Loading…</div>`);
  const d = await api("/api/dashboard");
  const s = d.stats;
  const used = me.usage.calls / me.plan.calls;
  const b = me.business;
  const steps = [
    [Boolean(b.description || b.services), "Tell the AI about your business", "#/app/settings"],
    [s.calls.total > 0, "Try a test call", "#/app/calls"],
    [Boolean(b.twilio_number), "Get your phone line connected (we'll set this up for you)", "#/app/settings"],
  ];
  page.innerHTML = `
    <div class="page-head"><h1>Good to see you, ${esc(me.user.name.split(" ")[0])}</h1>
      <a class="btn primary" href="#/app/calls">📞 Try a test call</a></div>
    ${used >= 1 ? `<div class="banner bad-banner">You've used all ${me.plan.calls.toLocaleString()} phone calls in your plan this month, so new calls go straight to your business phone. <a href="#/app/settings">Upgrade your plan</a> to keep the AI answering.</div>`
      : used >= 0.8 ? `<div class="banner">You've used ${me.usage.calls} of your ${me.plan.calls.toLocaleString()} phone calls this month. <a href="#/app/settings">Upgrade</a> if you expect more.</div>` : ""}
    ${steps.every(([done]) => done) ? "" : `<div class="card" style="margin-bottom:16px"><h2>Get set up</h2><div class="list">
      ${steps.map(([done, label, href]) => `<a class="list-item" href="${href}" style="color:inherit;text-decoration:none"><span>${done ? "✅" : "⬜"}</span><div class="grow">${label}</div></a>`).join("")}</div></div>`}
    <div class="grid cols-4">
      ${stat("Calls this month", s.calls.total, `${me.usage.calls} of ${me.plan.calls.toLocaleString()} phone calls on ${me.plan.name}`)}
      ${stat("New leads", s.leads.new, `${s.leads.conversionRate}% converted`)}
      ${stat("Bookings", s.bookings.total, `${s.bookings.byAI} booked by AI`)}
      ${stat("Follow-ups sent", s.followUps.total, `${d.dueLeads} lead${d.dueLeads === 1 ? "" : "s"} due now`)}
    </div>
    <div class="grid cols-2" style="margin-top:16px">
      <div class="card"><h2>Upcoming appointments</h2>
        <div class="list">${d.upcoming.map((b) => `<div class="list-item"><div class="grow"><strong>${esc(b.customer_name)}</strong>
          <div class="small muted">${esc(b.service || "Appointment")}</div></div><span class="badge brand">${fmtSlot(b.start_at)}</span></div>`).join("")
          || `<div class="empty">No upcoming appointments.</div>`}</div>
        <a href="#/app/bookings" class="small">View calendar →</a></div>
      <div class="card"><h2>Recent calls</h2>
        <div class="list">${d.recentCalls.map((c) => `<div class="list-item"><div class="grow"><div>${esc(c.summary || "Call in progress")}</div>
          <div class="small muted">${fmtWhen(c.started_at)} · ${c.source === "phone" ? esc(c.caller_number || "Phone") : "Test call"}</div></div>${outcomeBadge(c.outcome)}</div>`).join("")
          || `<div class="empty">No calls yet. Run a test call to see the receptionist in action.</div>`}</div>
        <a href="#/app/calls" class="small">All calls →</a></div>
    </div>`;
}

const stat = (label, value, delta) => `<div class="card stat"><div class="label">${label}</div><div class="value">${value}</div><div class="delta">${delta}</div></div>`;

// ===================================================================== calls

async function callsPage() {
  const page = shell("calls", `
    <div class="page-head"><h1>Calls</h1></div>
    <div class="grid cols-2">
      <div class="card phone">
        <div class="phone-head"><h2 style="margin:0">Test call</h2>
          <div style="display:flex;gap:6px;align-items:center">
            <label class="small" style="margin:0;display:flex;gap:4px;align-items:center"><input type="checkbox" id="voice" style="width:auto"> Speak replies</label>
            <button class="btn primary sm" id="start">Start call</button>
          </div></div>
        <div class="chat" id="chat"><div class="bubble system">Press “Start call” to ring your receptionist. Pretend to be a customer: ask a question or try to book.</div></div>
        <form class="composer" id="composer">
          <button type="button" class="btn mic" id="mic" title="Talk" disabled>🎤</button>
          <input id="say" placeholder="Type what the caller says…" disabled autocomplete="off">
          <button class="btn primary" id="send" disabled>Send</button>
        </form>
      </div>
      <div class="card"><h2>Call log</h2><div class="list" id="log"><div class="empty">Loading…</div></div></div>
    </div>`);

  const chat = page.querySelector("#chat"), input = page.querySelector("#say"), sendBtn = page.querySelector("#send");
  const startBtn = page.querySelector("#start"), micBtn = page.querySelector("#mic"), voice = page.querySelector("#voice");
  let callId = null, busy = false;

  const add = (role, text) => { const b = document.createElement("div"); b.className = `bubble ${role}`; b.innerHTML = text; chat.appendChild(b); chat.scrollTop = chat.scrollHeight; return b; };
  const setLive = (live) => { input.disabled = sendBtn.disabled = !live; micBtn.disabled = !live || !Recog; startBtn.textContent = live ? "Hang up" : "Start call"; startBtn.classList.toggle("danger", live); startBtn.classList.toggle("primary", !live); if (live) input.focus(); };
  const speak = (t) => { if (voice.checked && "speechSynthesis" in window) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(t)); } };

  async function agentTurn(promise) {
    busy = true; const typing = add("agent", `<span class="typing"><i></i><i></i><i></i></span>`);
    try {
      const r = await promise;
      typing.textContent = r.reply; speak(r.reply);
      if (r.callId) callId = r.callId;
      if (r.ended) { add("system", "Call ended"); callId = null; setLive(false); loadLog(); }
    } catch (e) { typing.remove(); add("system", esc(e.message)); }
    busy = false;
  }

  startBtn.onclick = async () => {
    if (callId) { await api(`/api/calls/${callId}/hangup`, { body: {} }); add("system", "You hung up"); callId = null; setLive(false); loadLog(); return; }
    chat.innerHTML = ""; add("system", "Ringing…"); setLive(true);
    await agentTurn(api("/api/calls/simulate", { body: {} }));
  };

  page.querySelector("#composer").onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim(); if (!text || !callId || busy) return;
    input.value = ""; add("caller", esc(text));
    await agentTurn(api(`/api/calls/${callId}/say`, { body: { text } }));
  };

  // Speech recognition (Chrome/Edge/Safari)
  const Recog = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Recog) {
    micBtn.onclick = () => {
      const r = new Recog(); r.lang = "en-US"; r.interimResults = false;
      micBtn.classList.add("on");
      r.onresult = (ev) => { input.value = ev.results[0][0].transcript; page.querySelector("#composer").requestSubmit(); };
      r.onend = () => micBtn.classList.remove("on");
      r.start();
    };
  } else micBtn.title = "Voice input isn't supported in this browser";

  async function loadLog() {
    const calls = await api("/api/calls");
    page.querySelector("#log").innerHTML = calls.map((c) => `
      <div class="list-item"><div class="grow">
        <div>${esc(c.summary || (c.status === "completed" ? "No summary" : "In progress"))}</div>
        <div class="small muted">${fmtWhen(c.started_at)} · ${c.source === "phone" ? "📞 " + esc(c.caller_number || "Phone call") : "🧪 Test call"}</div>
        <details class="transcript"><summary>Transcript (${c.transcript.length} lines)</summary>
          ${c.transcript.map((t) => `<div class="t-line"><strong>${t.role === "agent" ? esc(me.business.agent_name) : "Caller"}:</strong> ${esc(t.text)}</div>`).join("")}
        </details></div>${outcomeBadge(c.outcome)}</div>`).join("") || `<div class="empty">No calls yet.</div>`;
  }
  loadLog();
}

// ===================================================================== leads

const DELIVERY = { sent: "sent", failed: "failed to send", not_sent: "saved (phone line not connected yet)", logged: "saved" };

async function leadsPage() {
  const page = shell("leads", `
    <div class="page-head"><h1>Leads</h1>
      <div style="display:flex;gap:8px">${me.plan.autoChase ? '<button class="btn" id="chase">🎯 Chase due leads now</button>' : ""}<button class="btn primary" id="add">+ Add lead</button></div></div>
    <p class="muted small" style="margin-top:-10px">${!me.plan.autoChase ? `Use “Follow up” to send each lead an AI-drafted message. Automatic lead chasing is included in the Growth and Pro plans (<a href="#/app/settings">change plan</a>).` : me.business.auto_chase ? `Auto-chase is <strong>on</strong>: the AI follows up with new and contacted leads every ${me.business.chase_days} day(s), up to 4 times.` : "Auto-chase is off. Turn it on in Settings."}</p>
    <div class="card table-wrap"><div id="leads"><div class="empty">Loading…</div></div></div>`);

  async function load() {
    const leads = await api("/api/leads");
    page.querySelector("#leads").innerHTML = leads.length ? `
      <table><thead><tr><th>Lead</th><th>Interested in</th><th>Status</th><th>Next follow-up</th><th>Follow-ups</th><th></th></tr></thead><tbody>
      ${leads.map((l) => `<tr data-id="${l.id}">
        <td><strong>${esc(l.name)}</strong><div class="small muted">${esc(l.phone)} ${l.email ? "· " + esc(l.email) : ""}</div><div class="small muted">via ${esc(l.source)}</div>${l.opted_out ? '<span class="badge bad">Opted out of texts</span>' : !l.sms_ok && l.phone ? '<span class="badge warn">No text consent</span>' : ""}</td>
        <td>${esc(l.interest) || '<span class="muted">—</span>'}</td>
        <td><select data-f="status">${LEAD_STATUSES.map((s) => `<option ${s === l.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
        <td><input type="date" data-f="next_follow_up" value="${l.next_follow_up || ""}" style="width:auto;padding:5px 8px"></td>
        <td><span class="badge ${statusClass[l.status]}">${l.follow_up_count} sent</span>
          ${l.followUps.length ? `<details class="transcript"><summary>History</summary>${l.followUps.map((f) => `<div class="t-line small"><span class="muted">${fmtWhen(f.created_at)} · ${f.channel === "sms_in" ? "💬 They replied" : f.channel === "sms" ? `Text ${DELIVERY[f.delivery] || f.delivery}` : `${f.channel} ${f.delivery}`}</span><br>${esc(f.message)}</div>`).join("")}</details>` : ""}</td>
        <td style="white-space:nowrap"><button class="btn sm" data-act="chase" ${!l.phone || l.opted_out || !l.sms_ok ? `disabled title="${!l.phone ? "No phone number" : l.opted_out ? "This lead replied STOP" : "No consent to text"}"` : ""}>Follow up</button> <button class="btn sm danger" data-act="del" title="Delete">✕</button></td>
      </tr>`).join("")}</tbody></table>` : `<div class="empty">No leads yet. Leads appear here automatically when callers leave their details.</div>`;

    page.querySelectorAll("tr[data-id]").forEach((tr) => {
      const id = tr.dataset.id, lead = leads.find((l) => String(l.id) === id);
      tr.querySelectorAll("[data-f]").forEach((el) => el.onchange = async () => { await api(`/api/leads/${id}`, { method: "PUT", body: { [el.dataset.f]: el.value } }); toast("Saved"); });
      tr.querySelector('[data-act="del"]').onclick = async () => { if (confirm(`Delete ${lead.name}?`)) { await api(`/api/leads/${id}`, { method: "DELETE" }); load(); } };
      tr.querySelector('[data-act="chase"]').onclick = () => followUpModal(lead, load);
    });
  }

  page.querySelector("#add").onclick = () => modal(`
    <h2>Add lead</h2><form id="f">
      <div class="field"><label>Name</label><input name="name" required></div>
      <div class="row"><div class="field"><label>Phone</label><input name="phone"></div><div class="field"><label>Email</label><input name="email" type="email"></div></div>
      <div class="field"><label>Interested in</label><input name="interest"></div>
      <div class="field"><label>Estimated value ($)</label><input name="value" type="number" min="0"></div>
      <div class="field"><label>Notes</label><textarea name="notes"></textarea></div>
      <label class="small" style="display:flex;gap:8px;align-items:flex-start;margin-bottom:12px"><input type="checkbox" name="sms_ok" value="1" style="width:auto;margin-top:2px"> This person agreed to receive text messages from my business.</label>
      <div class="error" id="e"></div>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Add lead</button></div></form>`,
    (m, close) => m.querySelector("#f").onsubmit = async (e) => {
      e.preventDefault();
      try { await api("/api/leads", { body: Object.fromEntries(new FormData(e.target)) }); close(); load(); }
      catch (err) { m.querySelector("#e").textContent = err.message; }
    });

  if (page.querySelector("#chase")) page.querySelector("#chase").onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = "Chasing…";
    try { const r = await api("/api/leads/chase", { body: {} }); toast(r.chased ? `Followed up with ${r.chased} lead(s)` : "No leads are due for follow-up"); load(); }
    catch (err) { toast(err.message); }
    e.target.disabled = false; e.target.textContent = "🎯 Chase due leads now";
  };
  load();
}

function followUpModal(lead, onDone) {
  modal(`<h2>Follow up with ${esc(lead.name)}</h2>
    <p class="small muted">The AI drafted a text message to ${esc(lead.phone)}. Edit it if you like, then send. "Reply STOP to opt out." is added automatically.</p>
    <div class="field"><label>Message</label><textarea id="msg" rows="5" maxlength="480" placeholder="Drafting…" disabled></textarea></div>
    ${me.texting ? "" : `<div class="small muted">Your phone line isn't connected yet, so the message is saved on the lead but not sent.</div>`}
    <div class="error" id="e"></div>
    <div class="modal-actions"><button class="btn" id="redo">↻ Redraft</button><button class="btn" data-close>Cancel</button><button class="btn primary" id="send" disabled>Send</button></div>`,
  async (m, close) => {
    const msg = m.querySelector("#msg"), send = m.querySelector("#send");
    const draft = async () => {
      msg.disabled = send.disabled = true; msg.value = ""; msg.placeholder = "Drafting…";
      try { const d = await api(`/api/leads/${lead.id}/draft`, { body: {} }); msg.value = d.message; }
      catch (err) { m.querySelector("#e").textContent = err.message; }
      msg.disabled = send.disabled = false;
    };
    m.querySelector("#redo").onclick = draft;
    send.onclick = async () => {
      send.disabled = true;
      try { const r = await api(`/api/leads/${lead.id}/send`, { body: { message: msg.value } }); toast(`Text ${DELIVERY[r.delivery] || r.delivery}`); close(); onDone(); }
      catch (err) { m.querySelector("#e").textContent = err.message; send.disabled = false; }
    };
    draft();
  });
}

// ===================================================================== bookings

async function bookingsPage() {
  const page = shell("bookings", `
    <div class="page-head"><h1>Bookings</h1>
      <div style="display:flex;gap:8px;align-items:center">
        <select id="range" style="width:auto"><option value="upcoming">Upcoming</option><option value="past">Past 30 days</option></select>
        <button class="btn primary" id="new">+ New booking</button></div></div>
    <div id="list"><div class="empty">Loading…</div></div>`);

  const today = new Date().toISOString().slice(0, 10);
  const shift = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

  async function load() {
    const past = page.querySelector("#range").value === "past";
    const from = past ? shift(today, -30) : today, to = past ? shift(today, 1) : shift(today, 90);
    let rows = await api(`/api/bookings?from=${from}&to=${to}`);
    if (past) rows = rows.reverse();
    const groups = {};
    rows.forEach((b) => (groups[b.start_at.slice(0, 10)] ||= []).push(b));
    page.querySelector("#list").innerHTML = Object.keys(groups).length ? Object.entries(groups).map(([day, list]) => `
      <div class="day-group"><h3>${fmtDay(day)}</h3>
      ${list.map((b) => `<div class="booking ${b.status}" data-id="${b.id}">
        <div class="time">${fmtTime(b.start_at)}</div>
        <div class="grow" style="flex:1"><strong>${esc(b.customer_name)}</strong> ${b.source === "ai_receptionist" ? '<span class="badge brand">Booked by AI</span>' : ""}
          <div class="small muted">${esc(b.service || "Appointment")} ${b.customer_phone ? "· " + esc(b.customer_phone) : ""} ${b.customer_email ? "· " + esc(b.customer_email) : ""}</div>
          ${b.notes ? `<div class="small muted">${esc(b.notes)}</div>` : ""}</div>
        <span class="badge ${b.status === "confirmed" ? "ok" : b.status === "cancelled" ? "bad" : ""}">${b.status}</span>
        ${b.status === "confirmed" ? `<button class="btn sm" data-s="completed" title="Mark as completed">✓ Done</button><button class="btn sm danger" data-s="cancelled">Cancel</button>` : ""}
      </div>`).join("")}</div>`).join("") : `<div class="card empty">No bookings ${past ? "in the past 30 days" : "coming up"}.</div>`;
    page.querySelectorAll(".booking [data-s]").forEach((btn) => btn.onclick = async () => {
      if (btn.dataset.s === "cancelled" && !confirm("Cancel this booking?")) return;
      await api(`/api/bookings/${btn.closest(".booking").dataset.id}`, { method: "PUT", body: { status: btn.dataset.s } }); load();
    });
  }
  page.querySelector("#range").onchange = load;

  page.querySelector("#new").onclick = () => modal(`
    <h2>New booking</h2><form id="f">
      <div class="field"><label>Customer name</label><input name="name" required></div>
      <div class="row"><div class="field"><label>Phone</label><input name="phone"></div><div class="field"><label>Email</label><input name="email" type="email"></div></div>
      <div class="field"><label>Service</label><input name="service"></div>
      <div class="field"><label>Date</label><input type="date" id="date" min="${today}" value="${today}"></div>
      <div class="field"><label>Time</label><div class="slots" id="slots"></div></div>
      <div class="field"><label>Notes</label><textarea name="notes" rows="2"></textarea></div>
      <div class="error" id="e"></div>
      <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Book</button></div></form>`,
    (m, close) => {
      let chosen = null;
      const loadSlots = async () => {
        chosen = null;
        const slots = await api(`/api/availability?date=${m.querySelector("#date").value}`);
        const box = m.querySelector("#slots");
        box.innerHTML = slots.map((s) => `<button type="button" class="slot" data-s="${s}">${fmtTime(s)}</button>`).join("") || `<span class="muted small">No open times that day.</span>`;
        box.querySelectorAll(".slot").forEach((b) => b.onclick = () => { box.querySelectorAll(".slot").forEach((x) => x.classList.remove("sel")); b.classList.add("sel"); chosen = b.dataset.s; });
      };
      m.querySelector("#date").onchange = loadSlots; loadSlots();
      m.querySelector("#f").onsubmit = async (e) => {
        e.preventDefault();
        if (!chosen) return (m.querySelector("#e").textContent = "Pick a time.");
        try { await api("/api/bookings", { body: { ...Object.fromEntries(new FormData(e.target)), start: chosen } }); close(); toast("Booked"); load(); }
        catch (err) { m.querySelector("#e").textContent = err.message; }
      };
    });
  load();
}

// ===================================================================== reports

async function reportsPage(params) {
  const now = new Date();
  const thisMonth = now.toISOString().slice(0, 7);
  const page = shell("reports", `
    <div class="page-head"><h1>Monthly reports</h1>
      <div class="no-print" style="display:flex;gap:8px;align-items:center">
        <input type="month" id="month" value="${params.get("m") || thisMonth}" max="${thisMonth}" style="width:auto">
        <button class="btn primary" id="gen">Generate report</button></div></div>
    <div class="grid" style="grid-template-columns:220px 1fr;align-items:start" id="wrap">
      <div class="card no-print"><h2>Saved reports</h2><div class="list" id="saved"></div></div>
      <div id="report"><div class="card empty">Pick a month and generate a report. Reports for the previous month are also created automatically on the 1st.</div></div>
    </div>`);
  if (matchMedia("(max-width: 820px)").matches) page.querySelector("#wrap").style.gridTemplateColumns = "1fr";

  const loadSaved = async () => {
    const list = await api("/api/reports");
    page.querySelector("#saved").innerHTML = list.map((r) => `<a class="list-item" href="#/app/reports?m=${r.month}"><div class="grow">${monthName(r.month)}</div></a>`).join("") || `<div class="muted small">None yet.</div>`;
  };

  page.querySelector("#gen").onclick = async (e) => {
    const month = page.querySelector("#month").value;
    e.target.disabled = true; e.target.textContent = "Writing report…";
    page.querySelector("#report").innerHTML = `<div class="card empty">Analysing ${monthName(month)}…</div>`;
    try { renderReport(await api("/api/reports", { body: { month } })); loadSaved(); }
    catch (err) { page.querySelector("#report").innerHTML = `<div class="card error">${esc(err.message)}</div>`; }
    e.target.disabled = false; e.target.textContent = "Generate report";
  };

  function renderReport(r) {
    const s = r.stats, p = s.previousMonth;
    const delta = (a, b) => b ? `${a >= b ? "▲" : "▼"} ${Math.abs(Math.round(((a - b) / b) * 100))}% vs ${monthName(p.month)}` : `${monthName(p.month)}: ${b}`;
    page.querySelector("#report").innerHTML = `
      <div class="card">
        <div class="page-head" style="margin-bottom:10px"><div><h2 style="font-size:22px;margin:0">${esc(me.business.name)} — ${monthName(r.month)}</h2>
          <div class="small muted">Generated ${fmtWhen(r.created_at || new Date().toISOString())}</div></div>
          <button class="btn sm no-print" onclick="print()">🖨 Print / PDF</button></div>
        <div class="grid cols-4">
          ${stat("Calls handled", s.calls.total, delta(s.calls.total, p.calls))}
          ${stat("New leads", s.leads.new, delta(s.leads.new, p.leads))}
          ${stat("Bookings", s.bookings.total, delta(s.bookings.total, p.bookings))}
          ${stat("Lead conversion", s.leads.conversionRate + "%", `${s.followUps.total} follow-ups sent`)}
        </div>
        <div style="margin-top:20px"><div class="legend"><span>Calls</span><span class="b2">Bookings</span></div>${chart(s.daily)}</div>
        <div class="report-body">${r.narrative ? renderMd(r.narrative) : `<p class="muted">The written summary is being prepared and will appear here within about 10 minutes. The figures above are final.</p>`}</div>
      </div>`;
  }

  if (params.get("m")) {
    try { renderReport(await api(`/api/reports/${params.get("m")}`)); } catch { /* not generated yet */ }
  }
  loadSaved();
}

const monthName = (m) => new Date(m + "-15T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

function chart(daily) {
  const W = 600, H = 150, max = Math.max(1, ...daily.map((d) => Math.max(d.calls, d.bookings)));
  const bw = W / daily.length;
  const bars = daily.map((d, i) => {
    const h1 = (d.calls / max) * (H - 20), h2 = (d.bookings / max) * (H - 20);
    return `<rect class="bar" x="${i * bw + 1}" y="${H - 14 - h1}" width="${bw / 2 - 1}" height="${h1}" rx="1"><title>${d.day}: ${d.calls} calls</title></rect>
      <rect class="bar2" x="${i * bw + bw / 2}" y="${H - 14 - h2}" width="${bw / 2 - 1}" height="${h2}" rx="1"><title>${d.day}: ${d.bookings} bookings</title></rect>
      ${(i + 1) % 5 === 0 || i === 0 ? `<text x="${i * bw + bw / 2}" y="${H - 2}" text-anchor="middle">${i + 1}</text>` : ""}`;
  }).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg>`;
}

function renderMd(text) {
  const out = []; let inList = false;
  for (const raw of (text || "").split("\n")) {
    const line = raw.trim();
    if (/^[-*] /.test(line)) { if (!inList) { out.push("<ul>"); inList = true; } out.push(`<li>${inline(line.slice(2))}</li>`); continue; }
    if (inList) { out.push("</ul>"); inList = false; }
    if (/^#{1,3} /.test(line)) out.push(`<h2>${inline(line.replace(/^#+ /, ""))}</h2>`);
    else if (line) out.push(`<p>${inline(line)}</p>`);
  }
  if (inList) out.push("</ul>");
  return out.join("");
}
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|\s)_(.+?)_(?=\s|$)/g, "$1<em>$2</em>");

// ===================================================================== settings

const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];

async function settingsPage(params) {
  await loadPlans();
  const b = me.business;
  const tzs = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [b.timezone];
  const page = shell("settings", `
    <div class="page-head"><h1>Settings</h1></div>
    ${params.get("welcome") ? `<div class="card" style="margin-bottom:16px;border-color:var(--brand)"><h2>👋 Welcome! Let's set up your receptionist</h2><p class="muted" style="margin:0">Tell the AI about your business, your services and your hours. The more detail you add, the better it answers callers. Then head to <a href="#/app/calls">Calls</a> to try it.</p></div>` : ""}
    <div class="card" style="margin-bottom:16px">
      <div class="page-head" style="margin-bottom:6px"><h2 style="margin:0">Your plan</h2><span class="small muted">${me.usage.calls} of ${me.plan.calls.toLocaleString()} phone calls used this month</span></div>
      <div id="plan-box">${planPicker(me.business.plan)}</div>
      <div style="display:flex;justify-content:flex-end;gap:8px;align-items:center;flex-wrap:wrap"><span class="small muted" style="flex:1;min-width:200px">${billingStatusText()}</span>
        ${me.billing.enabled && me.business.stripe_customer_id ? '<button class="btn" id="portal">Manage billing</button>' : ""}
        <button class="btn primary" id="save-plan">${me.billing.active ? "Change plan" : "Continue to payment"}</button></div>
    </div>
    <form id="f" class="grid cols-2">
      <div class="card">
        <h2>Business</h2>
        <div class="field"><label>Business name</label><input name="name" value="${esc(b.name)}" required></div>
        <div class="row"><div class="field"><label>Industry</label><input name="industry" value="${esc(b.industry)}" placeholder="e.g. Dental clinic"></div>
          <div class="field"><label>Public phone</label><input name="phone" value="${esc(b.phone)}"></div></div>
        <div class="field"><label>What you do</label><textarea name="description" placeholder="A short description the AI can tell callers">${esc(b.description)}</textarea></div>
        <div class="field"><label>Services &amp; prices</label><textarea name="services" placeholder="e.g. Cleaning – $120 (60 min)&#10;Whitening – $300">${esc(b.services)}</textarea></div>
        <div class="field"><label>FAQ &amp; policies</label><textarea name="faq" rows="5" placeholder="Parking, cancellation policy, insurance, payment methods…">${esc(b.faq)}</textarea></div>
      </div>
      <div>
        <div class="card" style="margin-bottom:16px">
          <h2>Hours &amp; booking</h2>
          <div class="row"><div class="field"><label>Timezone</label><select name="timezone">${tzs.map((t) => `<option ${t === b.timezone ? "selected" : ""}>${t}</option>`).join("")}</select></div>
            <div class="field"><label>Appointment length</label><select name="slot_minutes">${[15, 30, 45, 60, 90, 120].map((n) => `<option value="${n}" ${n === b.slot_minutes ? "selected" : ""}>${n} minutes</option>`).join("")}</select></div></div>
          <div class="hours-grid">
            ${DAYS.map(([k, l]) => { const h = b.hours[k]; return `<strong>${l}</strong>
              <label style="margin:0;display:flex;gap:5px;align-items:center"><input type="checkbox" data-open="${k}" ${h ? "checked" : ""}> Open</label>
              <input type="time" data-from="${k}" value="${h?.open || "09:00"}"><input type="time" data-to="${k}" value="${h?.close || "17:00"}">`; }).join("")}
          </div>
        </div>
        <div class="card" style="margin-bottom:16px">
          <h2>AI receptionist</h2>
          <div class="row"><div class="field"><label>Agent name</label><input name="agent_name" value="${esc(b.agent_name)}"></div>
            <div class="field"><label>Tone</label><input name="agent_tone" value="${esc(b.agent_tone)}"></div></div>
          <h2 style="margin-top:8px">Lead follow-up</h2>
          ${!me.plan.autoChase ? '<p class="small muted">Automatic lead chasing is included in the Growth and Pro plans.</p>' : ""}
          <div class="row"><div class="field"><label>Auto-chase leads</label><select name="auto_chase" ${!me.plan.autoChase ? "disabled" : ""}><option value="1" ${b.auto_chase ? "selected" : ""}>On</option><option value="0" ${!b.auto_chase ? "selected" : ""}>Off</option></select></div>
            <div class="field"><label>Days between follow-ups</label><input name="chase_days" type="number" min="1" max="30" value="${b.chase_days}"></div></div>
        </div>
        <div class="card">
          <h2>Phone line</h2>
          ${b.twilio_number ? `<p>Your receptionist's number: <strong>${esc(b.twilio_number)}</strong> <span class="badge ok">Connected</span></p>
            <p class="small muted">Give this number to customers, or forward your existing business line to it (your phone company can set up call forwarding). If you go over your plan's calls, callers are passed to your public phone number above.</p>`
          : `<p><span class="badge warn">Not connected yet</span></p><p class="small muted">We set up your receptionist's phone number for you, usually within one business day of signing up. You'll see it here once it's ready. Until then you can try everything with test calls.</p>`}
        </div>
      </div>
      <div style="grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px"><span class="error" id="e"></span><button class="btn primary lg">Save settings</button></div>
    </form>`);

  wirePlanPicker(page.querySelector("#plan-box"));
  page.querySelector("#portal")?.addEventListener("click", openPortal);
  page.querySelector("#save-plan").onclick = async () => {
    const plan = page.querySelector("#plan-box input:checked").value;
    if (!me.billing.active) { try { await startCheckout(plan); } catch (err) { toast(err.message); } return; }
    if (plan === me.business.plan) return toast(`You're already on ${me.plan.name}`);
    const next = PLANS.find((p) => p.id === plan);
    if (me.billing.enabled && !confirm(`Switch to ${next.name} for $${next.price.toLocaleString("en-US")}/month? The difference is prorated on your next invoice.`)) return;
    try { await api("/api/billing/change-plan", { body: { plan } }); me = null; await loadMe(); toast(`You're on the ${me.plan.name} plan`); settingsPage(new URLSearchParams()); }
    catch (err) { toast(err.message); }
  };
  page.querySelector("#f").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (!me.plan.autoChase) delete body.auto_chase;
    body.slot_minutes = Number(body.slot_minutes); if ("auto_chase" in body) body.auto_chase = Number(body.auto_chase); body.chase_days = Number(body.chase_days);
    body.hours = Object.fromEntries(DAYS.map(([k]) => [k, page.querySelector(`[data-open=${k}]`).checked
      ? { open: page.querySelector(`[data-from=${k}]`).value, close: page.querySelector(`[data-to=${k}]`).value } : null]));
    try { await api("/api/business", { method: "PUT", body }); me = null; await loadMe(); toast("Settings saved"); }
    catch (err) { page.querySelector("#e").textContent = err.message; }
  };
}

// ===================================================================== owner (ADMIN_EMAILS only)

async function ownerPage() {
  const page = shell("owner", `<div class="page-head"><h1>Owner</h1></div>
    <p class="muted small" style="margin-top:-10px">Every customer account. Connect each one's phone number here after buying it in Twilio.</p>
    <div class="card table-wrap"><div id="rows"><div class="empty">Loading…</div></div></div>`);
  async function load() {
    const rows = await api("/api/owner/businesses");
    page.querySelector("#rows").innerHTML = rows.length ? `<table><thead><tr><th>Business</th><th>Plan</th><th>Phone calls this month</th><th>Receptionist number</th><th></th></tr></thead><tbody>
      ${rows.map((b) => `<tr data-id="${b.id}" data-user="${b.user_id}">
        <td><strong>${esc(b.name)}</strong><div class="small muted">${esc(b.owner_name)} · ${esc(b.email)}</div><div class="small muted">Joined ${fmtWhen(b.joined)}</div></td>
        <td>${esc(b.plan)} <span class="badge ${b.active ? "ok" : "warn"}">${b.status === "none" ? (b.active ? "free" : "not paid") : esc(b.status)}</span></td>
        <td>${b.phone_calls}</td>
        <td><div style="display:flex;gap:6px"><input data-num value="${esc(b.twilio_number)}" placeholder="+15551234567" style="min-width:150px"><button class="btn sm" data-act="num">Save</button></div></td>
        <td><button class="btn sm" data-act="reset">Reset link</button></td></tr>`).join("")}</tbody></table>` : `<div class="empty">No customers yet.</div>`;
    page.querySelectorAll("tr[data-id]").forEach((tr) => {
      tr.querySelector('[data-act="num"]').onclick = async (e) => {
        e.target.disabled = true;
        try { const r = await api(`/api/owner/businesses/${tr.dataset.id}/number`, { body: { number: tr.querySelector("[data-num]").value } }); toast(r.note); }
        catch (err) { toast(err.message); }
        e.target.disabled = false;
      };
      tr.querySelector('[data-act="reset"]').onclick = async () => {
        try {
          const { link } = await api(`/api/owner/users/${tr.dataset.user}/reset-link`, { body: {} });
          modal(`<h2>Password reset link</h2><p class="small muted">Send this to the customer. It works once, for one hour.</p><div class="code" style="word-break:break-all">${esc(link)}</div>
            <div class="modal-actions"><button class="btn primary" data-close>Done</button></div>`);
        } catch (err) { toast(err.message); }
      };
    });
  }
  load();
}

// ===================================================================== router

async function loadMe() {
  if (!me) me = await fetch("/api/me").then((r) => (r.ok ? r.json() : null));
  return me;
}

let routeId = 0;
async function route() {
  const id = ++routeId;
  const stale = () => id !== routeId; // the visitor has already moved on to another page
  const [path, query] = (location.hash.slice(1) || "/").split("?");
  const params = new URLSearchParams(query);
  document.getElementById("modal-root").innerHTML = "";
  setPreviewGate(null);
  window.speechSynthesis?.cancel();

  if (path === "/terms" || path === "/privacy") return legalPage(path.slice(1));
  if (path === "/reset") return resetPage(params);
  if (!path.startsWith("/app")) {
    const signedIn = await loadMe();
    if (stale()) return;
    if (signedIn) return go("/app");
    if (path === "/forgot") return forgotPage();
    return path === "/login" ? authPage("login") : path === "/signup" ? authPage("signup") : previewPage();
  }
  const signedIn = await loadMe();
  if (stale()) return;
  if (!signedIn) return go("/login");
  const pages = { "": overviewPage, calls: callsPage, leads: leadsPage, bookings: bookingsPage, reports: reportsPage, settings: settingsPage, ...(me.user.isOwner ? { owner: ownerPage } : {}) };
  const key = path.replace(/^\/app\/?/, "");
  if (params.get("checkout") === "success" && params.get("session_id")) {
    try { await api("/api/billing/confirm", { body: { sessionId: params.get("session_id") } }); me = null; await loadMe(); toast("Payment received. Your receptionist is on!"); }
    catch (err) { toast(err.message); }
    history.replaceState(null, "", "#/app/settings?welcome=1");
  }
  if (params.get("checkout") === "cancelled") toast("Checkout cancelled. You can pick a plan whenever you're ready.");
  await loadPlans();
  if (stale()) return;
  if (me.billing.enabled && !me.billing.active && key !== "settings" && key !== "owner") return paywallPage();
  try { await (pages[key] || overviewPage)(params); }
  catch (e) { console.error(e); toast(e.message); }
}

window.addEventListener("hashchange", route);
route();
