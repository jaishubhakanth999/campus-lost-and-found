#!/usr/bin/env node
'use strict';

/**
 * Sends one real test email through the configured SMTP account.
 *
 * This is the fastest way to tell "the code is broken" from "the mailbox is
 * refusing us" — it prints the provider's own reply, which is what actually
 * explains a failure.
 *
 *   SMTP_HOST=smtp-relay.brevo.com SMTP_PORT=587 SMTP_SECURE=false \
 *   SMTP_USER=you@example.com SMTP_PASS=xsmtpsib-… \
 *   MAIL_FROM='CampusConnect <verified@example.com>' \
 *   node scripts/test-email.js you@example.com
 *
 * Or put those in .env and run:  node scripts/test-email.js you@example.com
 */

const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: process.env.ENV_FILE || path.join(process.cwd(), '.env') });

const to = process.argv[2];
if (!to) {
  console.error('Usage: node scripts/test-email.js <recipient@example.com>');
  process.exit(1);
}

const required = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  console.error('Missing environment variables:', missing.join(', '));
  console.error('\nBrevo needs:');
  console.error('  SMTP_HOST=smtp-relay.brevo.com');
  console.error('  SMTP_PORT=587');
  console.error('  SMTP_SECURE=false');
  console.error('  SMTP_USER=<your Brevo login email>');
  console.error('  SMTP_PASS=<the SMTP key, starts with xsmtpsib->');
  console.error("  MAIL_FROM=CampusConnect <a sender you verified in Brevo>");
  process.exit(1);
}

const nodemailer = require('nodemailer');

(async () => {
  const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true';
  const port = Number(process.env.SMTP_PORT);

  console.log('transport :', `${process.env.SMTP_HOST}:${port}`, secure ? '(implicit TLS)' : '(STARTTLS)');
  console.log('user      :', process.env.SMTP_USER);
  console.log('from      :', process.env.MAIL_FROM);
  console.log('to        :', to);
  console.log('');

  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    requireTLS: !secure,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  try {
    console.log('verifying credentials…');
    await transport.verify();
    console.log('  ✓ server accepted the credentials\n');

    const info = await transport.sendMail({
      from: process.env.MAIL_FROM,
      to,
      subject: 'CampusConnect — SMTP test',
      text: 'If you can read this, CampusConnect can send mail from this account.',
      html:
        '<div style="font-family:system-ui,sans-serif;padding:24px">' +
        '<h2 style="color:#236b50;margin:0 0 8px">CampusConnect</h2>' +
        '<p>If you can read this, CampusConnect can send mail from this account.</p>' +
        '<p style="color:#5e6b64;font-size:13px">Sent from scripts/test-email.js</p></div>',
    });

    console.log('  ✓ message accepted by the server');
    console.log('    messageId:', info.messageId);
    console.log('    response :', info.response);
    console.log('\nCheck the inbox (and the spam folder). If it never arrives, the');
    console.log('provider accepted it but the receiving side filtered it — verify the');
    console.log('sender domain in your mail provider.');
  } catch (err) {
    console.error('  ✗ FAILED:', err.message);
    const code = err.responseCode;
    console.error('');
    if (code === 535 || code === 534 || /auth/i.test(err.message)) {
      console.error('The provider rejected the login. For Brevo the user is your');
      console.error('account email and the password is an SMTP key (xsmtpsib-…), not');
      console.error('your normal password.');
    } else if (code === 553 || /sender|from/i.test(err.message)) {
      console.error('The From address is not allowed. Verify it under');
      console.error('Brevo → Senders, Domains & Dedicated IPs → Senders.');
    } else if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND/i.test(err.message)) {
      console.error('Could not reach the SMTP host. Check SMTP_HOST/SMTP_PORT, and');
      console.error('note that some networks block outbound port 587 or 465.');
    } else if (code === 550) {
      console.error('The provider refused the recipient or the sender.');
    }
    process.exit(1);
  }
})();
