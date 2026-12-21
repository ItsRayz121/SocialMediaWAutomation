import type { Env } from '../env';

/**
 * Account email (verification, password reset) through Resend's HTTP API. Off until both RESEND_API_KEY (secret)
 * and EMAIL_FROM (var, e.g. "Quilark <hello@quilark.xyz>" on a domain verified in Resend) are set. While off,
 * sign-up works without verification and "Forgot password" is hidden.
 */
export const emailOn = (env: Env) => Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One short message with a single button. Throws on failure so the auth endpoint reports it. */
export async function sendActionEmail(env: Env, o: { to: string; subject: string; intro: string; action: string; url: string; outro: string }) {
  if (!emailOn(env)) throw new Error('Email is not set up on this server.');
  // Only ever link to our own address: Better Auth builds the URL from the request, so pin it to BETTER_AUTH_URL.
  const base = env.BETTER_AUTH_URL.replace(/\/+$/, '');
  if (!o.url.startsWith(`${base}/`)) throw new Error('Unexpected link.');
  const text = `${o.intro}\n\n${o.action}: ${o.url}\n\n${o.outro}\n`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1b2420;max-width:480px">
<p>${esc(o.intro)}</p>
<p><a href="${esc(o.url)}" style="display:inline-block;background:#1e6b55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(o.action)}</a></p>
<p style="color:#5e6863;font-size:14px">${esc(o.outro)}</p></div>`;
  await send(env, o.to, o.subject, text, html);
}

/** The code that proves an address. It is typed into the signed-in app, so it can't confirm a stranger's account. */
export async function sendCodeEmail(env: Env, to: string, code: string) {
  const intro = 'Type this code in Quilark to confirm your email:';
  const outro = 'It works for 10 minutes. If you didn’t ask for it, ignore this email and don’t share the code: someone may be trying to use your address.';
  await send(env, to, `${code} is your Quilark code`, `${intro}\n\n${code}\n\n${outro}\n`,
    `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1b2420;max-width:480px">
<p>${esc(intro)}</p>
<p style="font-size:28px;font-weight:600;letter-spacing:4px">${esc(code)}</p>
<p style="color:#5e6863;font-size:14px">${esc(outro)}</p></div>`);
}

async function send(env: Env, to: string, subject: string, text: string, html: string) {
  if (!emailOn(env)) throw new Error('Email is not set up on this server.');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text, html }),
  });
  if (!res.ok) {
    console.error('email send failed', res.status); // never log the address or body
    throw new Error('Could not send the email. Try again later.');
  }
}
