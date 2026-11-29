#!/usr/bin/env node
'use strict';

/**
 * Owner-only: recover a live one-time code when email is not reaching you.
 *
 * The database stores only an HMAC of the code, keyed by OTP_PEPPER, so a plain
 * SELECT cannot show it. With the pepper you can search the 1,000,000 possible
 * codes in a couple of seconds — which is exactly why the pepper is a secret and
 * why this script is a local tool, not an endpoint.
 *
 * It grants no access you do not already have: holding OTP_PEPPER and
 * DATABASE_URL is already enough to mint a session (JWT_SECRET sits beside them).
 *
 *   DATABASE_URL='postgresql://…' OTP_PEPPER='…' \
 *     node scripts/reveal-otp.js you@saiuniversity.edu.in
 *
 *   … --purpose admin_login     (default: whatever is live)
 *   … --all                     show every live code for that account
 *
 * Use it to get unstuck, then fix mail. Every use is printed to stdout, and the
 * code is single-use, so nothing is weakened by reading it.
 */

const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ path: process.env.ENV_FILE || path.join(process.cwd(), '.env') });

const { query } = require('../src/db/pool');
const { hashCode } = require('../src/lib/otp');

const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith('-'));
const purposeArg = args.includes('--purpose') ? args[args.indexOf('--purpose') + 1] : null;
const showAll = args.includes('--all');

if (!email) {
  console.error('Usage: node scripts/reveal-otp.js <email> [--purpose signup|login|admin_login] [--all]');
  process.exit(1);
}

if (!process.env.DATABASE_URL || !process.env.OTP_PEPPER) {
  console.error('DATABASE_URL and OTP_PEPPER must be set (copy them from the Render environment).');
  process.exit(1);
}
if (/[.…]{3}|<[^>]+>|YOUR|PASTE|REPLACE/i.test(process.env.DATABASE_URL)) {
  console.error('DATABASE_URL still contains a placeholder — replace it with the real password.');
  process.exit(1);
}

function bruteForce(digest, purpose) {
  // 000000 … 999999, padded exactly as generateCode() pads.
  for (let n = 0; n < 1_000_000; n += 1) {
    const code = String(n).padStart(6, '0');
    if (hashCode(code, purpose) === digest) return code;
  }
  return null;
}

(async () => {
  const { rows: users } = await query(
    `select id, name, email, role, status from users where lower(email) = lower($1)`,
    [email]
  );

  if (!users.length) {
    console.error(`No account for ${email}.`);
    process.exit(1);
  }
  const user = users[0];

  const params = [user.id];
  let sql = `select id, purpose, code_hash, attempts, max_attempts, expires_at, created_at
               from otp_codes
              where user_id = $1 and consumed_at is null and expires_at > now()`;
  if (purposeArg) {
    params.push(purposeArg);
    sql += ` and purpose = $${params.length}`;
  }
  sql += ' order by created_at desc' + (showAll ? '' : ' limit 1');

  const { rows: codes } = await query(sql, params);

  console.log(`${user.name} <${user.email}> · ${user.role} · ${user.status}`);

  if (!codes.length) {
    console.log('\nNo live code right now.');
    console.log('Request one first (POST /api/auth/login or /api/auth/resend-otp), then run this again.');
    await query('select 1');
    process.exit(0);
  }

  for (const row of codes) {
    const expiresIn = Math.round((new Date(row.expires_at).getTime() - Date.now()) / 1000);
    process.stdout.write(`\n${row.purpose.padEnd(12)} `);
    const code = bruteForce(row.code_hash, row.purpose);
    if (code) {
      console.log(`code ${code}  ·  expires in ${expiresIn}s  ·  attempts ${row.attempts}/${row.max_attempts}`);
    } else {
      console.log(`could not match (wrong OTP_PEPPER for this deployment?)`);
    }
  }

  console.log('\nSingle use. It is spent the moment it is verified, and the row is');
  console.log('deleted when a mail send fails.');
  process.exit(0);
})().catch((err) => {
  console.error('failed:', err.message);
  process.exit(1);
});
