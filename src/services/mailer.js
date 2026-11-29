'use strict';

/**
 * Email delivery.
 *
 * Three transports, selected by MAIL_TRANSPORT:
 *   smtp    — production (Nodemailer + your provider's SMTP credentials)
 *   file    — development: messages are written to tmp/mail-outbox so a
 *             developer can read the OTP without it ever touching the console
 *   capture — tests: messages are held in memory and asserted on
 *
 * Credentials live only in environment variables. Nothing here is ever logged.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const nodemailer = require('nodemailer');
const { getConfig } = require('../config/env');
const logger = require('../lib/logger');

let smtpTransport;
let captured = [];

function getSmtpTransport() {
  if (!smtpTransport) {
    const cfg = getConfig();
    smtpTransport = nodemailer.createTransport({
      host: cfg.SMTP_HOST,
      port: cfg.SMTP_PORT,
      secure: cfg.SMTP_SECURE,
      auth: cfg.SMTP_USER ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS } : undefined,
      pool: true,
      maxConnections: 3,
      // Without these a blocked SMTP port hangs the request until the host's
      // proxy gives up and returns an HTML 502 — which the browser shows as
      // "Something went wrong", with no clue what happened.
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });
  }
  return smtpTransport;
}

async function deliver({ to, subject, html, text }) {
  const cfg = getConfig();

  if (cfg.MAIL_TRANSPORT === 'capture') {
    captured.push({ to, subject, html, text, at: new Date() });
    return { messageId: `capture-${captured.length}` };
  }

  if (cfg.MAIL_TRANSPORT === 'file') {
    const dir = path.resolve(cfg.MAIL_OUTBOX_DIR);
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeTo = String(to).replace(/[^a-z0-9@._-]/gi, '_');
    const base = path.join(dir, `${stamp}-${safeTo}`);
    await fs.writeFile(`${base}.html`, html, 'utf8');
    await fs.writeFile(`${base}.json`, JSON.stringify({ to, subject, at: stamp }, null, 2), 'utf8');
    return { messageId: `file-${stamp}` };
  }

  if (cfg.MAIL_TRANSPORT === 'brevo') {
    if (!cfg.BREVO_API_KEY) {
      throw Object.assign(new Error('BREVO_API_KEY is not set'), {
        code: 'ENOKEY',
        responseCode: null,
        response: 'BREVO_API_KEY is not set on this server',
      });
    }
    return sendViaBrevoApi({ to, subject, html, text }, cfg);
  }

  return getSmtpTransport().sendMail({ from: cfg.MAIL_FROM, to, subject, html, text });
}

/**
 * Brevo's transactional API over HTTPS.
 *
 * Same Brevo account as SMTP, but nothing goes near port 587/465 — useful when a
 * host blocks those, and it needs one secret (the API key, `xkeysib-…`) instead
 * of host/port/secure/user/password.
 *
 * MAIL_FROM may be "Name <address>"; Brevo wants those split into sender.name
 * and sender.email.
 */
function parseSender(from) {
  const match = String(from || '').match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (match) return { name: match[1] || undefined, email: match[2].trim() };
  return { email: String(from || '').trim() };
}

async function sendViaBrevoApi({ to, subject, html, text }, cfg) {
  const sender = parseSender(cfg.MAIL_FROM);
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      'api-key': cfg.BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender,
      to: [{ email: String(to) }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });

  const body = await res.text();
  if (!res.ok) {
    // Surface Brevo's own wording: 401 bad key, 400 "sender not valid", etc.
    const err = new Error(`Brevo API ${res.status}: ${body.slice(0, 300)}`);
    err.code = res.status === 401 ? 'EAUTH' : 'EBREVO';
    err.responseCode = res.status;
    err.response = body;
    throw err;
  }

  let parsed = {};
  try {
    parsed = JSON.parse(body);
  } catch {
    /* the API usually returns JSON; ignore an empty body */
  }
  return { messageId: parsed.messageId || `brevo-${Date.now()}` };
}

/**
 * Sends a message. Delivery failures are logged and swallowed: a broken mail
 * server must not turn a valid registration into a 500, and the caller decides
 * whether the flow can continue without the email.
 */
async function send({ to, subject, html, text }) {
  try {
    const info = await deliver({ to, subject, html, text });
    logger.info('email sent', { to, subject, transport: getConfig().MAIL_TRANSPORT });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    // The provider's own reply is what identifies the cause: 535 is a bad SMTP
    // key, 553/550 is an unverified From address, a timeout is a blocked port.
    // err.message alone usually omits it, which is why "mail delivery failed"
    // told nobody anything. Field names avoid the logger's redaction list.
    logger.error('email delivery failed', {
      to,
      subject,
      smtpErrno: err.code || null,
      smtpStatus: err.responseCode || null,
      smtpReply: typeof err.response === 'string' ? err.response.slice(0, 300) : null,
      message: err.message,
    });
    return {
      ok: false,
      error: err.message,
      transport: getConfig().MAIL_TRANSPORT,
      status: err.responseCode || null,
      providerReply: typeof err.response === 'string' ? err.response.slice(0, 160) : err.code || null,
    };
  }
}

/**
 * Opens a connection and authenticates, without sending anything.
 *
 * Called once at boot so the deploy log states plainly whether email can work.
 * Never throws: a mail problem must not stop the API from serving pages.
 */
async function verifyTransport() {
  const cfg = getConfig();

  if (cfg.MAIL_TRANSPORT === 'brevo') {
    // GET /v3/account costs nothing and proves the key; it does not send mail.
    try {
      const res = await fetch('https://api.brevo.com/v3/account', {
        headers: { 'api-key': cfg.BREVO_API_KEY, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const body = await res.text();
        throw Object.assign(new Error(`Brevo API ${res.status}: ${body.slice(0, 200)}`), {
          code: res.status === 401 ? 'EAUTH' : 'EBREVO',
          responseCode: res.status,
          response: body,
        });
      }
      const account = await res.json().catch(() => ({}));
      logger.info('brevo api verified', {
        transport: 'brevo',
        company: account.companyName || null,
        email: account.email || null,
        from: cfg.MAIL_FROM,
      });
      return { ok: true };
    } catch (err) {
      logger.error('brevo api verification FAILED — email will not work until this is fixed', {
        transport: 'brevo',
        smtpErrno: err.code || null,
        smtpStatus: err.responseCode || null,
        smtpReply: typeof err.response === 'string' ? err.response.slice(0, 300) : null,
        message: err.message,
      });
      return { ok: false, error: err.message };
    }
  }

  if (cfg.MAIL_TRANSPORT !== 'smtp') {
    logger.info('email transport', { transport: cfg.MAIL_TRANSPORT, verified: 'skipped' });
    return { ok: true, skipped: true };
  }
  try {
    await getSmtpTransport().verify();
    logger.info('smtp verified', { host: cfg.SMTP_HOST, port: cfg.SMTP_PORT, from: cfg.MAIL_FROM });
    return { ok: true };
  } catch (err) {
    logger.error('smtp verification FAILED — email will not work until this is fixed', {
      host: cfg.SMTP_HOST,
      port: cfg.SMTP_PORT,
      smtpErrno: err.code || null,
      smtpStatus: err.responseCode || null,
      smtpReply: typeof err.response === 'string' ? err.response.slice(0, 300) : null,
      message: err.message,
    });
    return { ok: false, error: err.message };
  }
}

/* ---- test helpers ---- */
function capturedMessages() {
  return captured;
}
function lastCapturedTo(email) {
  return [...captured].reverse().find((m) => m.to === email);
}
function clearCaptured() {
  captured = [];
}

module.exports = {
  send,
  verifyTransport,
  capturedMessages,
  lastCapturedTo,
  clearCaptured,
  _parseSender: parseSender, // exposed for a unit test; not part of the API
};
