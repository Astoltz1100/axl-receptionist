// Transactional email (password resets) through Resend's HTTP API.
// Set RESEND_API_KEY and EMAIL_FROM (an address on a domain you've verified in Resend).
export const EMAIL_ENABLED = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

export async function sendEmail({ to, subject, text }) {
  if (!EMAIL_ENABLED) return false;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, text }),
  });
  if (!res.ok) {
    console.error("Email failed:", res.status, await res.text().catch(() => ""));
    return false;
  }
  return true;
}
