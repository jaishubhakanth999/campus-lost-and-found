#!/usr/bin/env node
'use strict';

/**
 * Demo data for testing: accounts, listings, a claim, and a known one-time code.
 *
 * Why a known code: email delivery is the one part of this system you cannot
 * test without a mailbox. The app stores only an HMAC of each code, so a demo
 * sign-in needs a code the script can insert deliberately — this one, not one
 * that leaked.
 *
 *   DATABASE_URL='postgresql://…' OTP_PEPPER='…' npm run seed:demo
 *
 * Safe to re-run: accounts are upserted, listings are matched by title + owner,
 * and any live demo code is replaced rather than duplicated.
 *
 * Refuses to run against a database with real accounts unless --force is passed,
 * because demo passwords are public knowledge.
 */

const path = require('node:path');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');

dotenv.config({ path: process.env.ENV_FILE || path.join(process.cwd(), '.env') });

const { Client } = require('pg');
const crypto = require('node:crypto');

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const NO_OTP = args.includes('--no-otp');


const DEMO_CODE = '246810';
const OTP_MINUTES = 30;
const STUDENT_PASSWORD = 'DemoStudent#2026';
const ADMIN_PASSWORD = 'DemoAdmin#2026';

const ACCOUNTS = [
  { name: 'Demo Administrator', email: 'demo.admin@saiuniversity.edu.in', role: 'admin', password: ADMIN_PASSWORD },
  { name: 'Asha Rao', email: 'demo.asha@saiuniversity.edu.in', role: 'student', password: STUDENT_PASSWORD },
  { name: 'Vikram Iyer', email: 'demo.vikram@saiuniversity.edu.in', role: 'student', password: STUDENT_PASSWORD },
  { name: 'Meera Nair', email: 'demo.meera@saiuniversity.edu.in', role: 'student', password: STUDENT_PASSWORD },
  { name: 'Rohit Das', email: 'demo.rohit@saiuniversity.edu.in', role: 'student', password: STUDENT_PASSWORD },
];

const ITEMS = [
  {
    owner: 'demo.asha@saiuniversity.edu.in', type: 'found', title: 'Brown leather wallet',
    category: 'Accessories', location: 'Central Library',
    description: 'Found on the reading table by the window. Contains a library card and a folded receipt.',
  },
  {
    owner: 'demo.asha@saiuniversity.edu.in', type: 'lost', title: 'Blue water bottle with stickers',
    category: 'Other', location: 'Block C canteen',
    description: 'Left it on the table after lunch. Has a faded ISRO sticker and a dented base.',
  },
  {
    owner: 'demo.vikram@saiuniversity.edu.in', type: 'lost', title: 'Student ID card',
    category: 'ID Cards', location: 'Sports ground',
    description: 'Lost during the inter-department match. Name on the card is Vikram Iyer, CSE third year.',
  },
  {
    owner: 'demo.vikram@saiuniversity.edu.in', type: 'found', title: 'Scientific calculator',
    category: 'Electronics', location: 'Exam hall 2',
    description: 'Left behind after the morning paper. Casio fx-991, name scratched off the back.',
  },
  {
    owner: 'demo.meera@saiuniversity.edu.in', type: 'lost', title: 'Black umbrella',
    category: 'Other', location: 'Main gate',
    description: 'Compact black umbrella with a wooden handle, lost on a rainy Tuesday evening.',
  },
  {
    owner: 'demo.rohit@saiuniversity.edu.in', type: 'found', title: 'Set of hostel keys',
    category: 'Keys', location: 'Hostel B corridor',
    description: 'Three keys on a red tag with a room number written in marker. Handed to the warden.',
  },
];

const ssl = String(process.env.DATABASE_SSL || '').toLowerCase() === 'true' ? { rejectUnauthorized: false } : undefined;

function hashCode(code, purpose) {
  return crypto.createHmac('sha256', process.env.OTP_PEPPER).update(`${purpose}:${code}`).digest('hex');
}

/**
 * @param {{ query: (text: string, params?: any[]) => Promise<{ rows: any[] }> }} db
 *        anything with a pg-compatible query(); a Client in the CLI, the app's
 *        pool in tests.
 */
function assertRealDatabaseUrl(value) {
  // Copy-pasted examples keep their placeholder, and the failure ("password
  // authentication failed") says nothing about why.
  if (/[.…]{3}|<[^>]+>|YOUR|PASTE|REPLACE/i.test(value)) {
    console.error('DATABASE_URL still contains a placeholder:');
    console.error('  ' + value.replace(/:[^:@/]+@/, ':***@'));
    console.error('Replace it with the real password (Settings -> Database in Supabase).');
    process.exit(1);
  }
}

async function seedDemo(db, options = {}) {
  // The CLI passes --otp-only / --email; an importer can pass the same options.
  const OTP_ONLY = Boolean(options.otpOnly) || args.includes('--otp-only');
  const onlyEmail = options.email || (args.includes('--email') ? args[args.indexOf('--email') + 1] : null);
  const onlyPurpose = options.purpose || (args.includes('--purpose') ? args[args.indexOf('--purpose') + 1] : null);
  if (!process.env.OTP_PEPPER) {
    throw new Error('OTP_PEPPER must be set: the demo code is hashed with it.');
  }
  const client = db;
  {
    const { rows: existing } = await client.query(
      `select count(*)::int as n from users where email not like 'demo.%@saiuniversity.edu.in'`
    );
    if (existing[0].n > 0 && !FORCE) {
      console.error(`This database already has ${existing[0].n} non-demo account(s).`);
      console.error('Demo passwords are public, so the script will not touch a real deployment by accident.');
      console.error('Re-run with --force if this really is a test database.');
      process.exit(1);
    }

    const rounds = Number(process.env.BCRYPT_ROUNDS || 12);

    // ---- accounts -----------------------------------------------------------
    const ids = {};
    if (OTP_ONLY) {
      const { rows } = onlyEmail
        ? await client.query(`select id, email, role from users where lower(email) = lower($1)`, [onlyEmail])
        : await client.query(`select id, email, role from users where email like 'demo.%@saiuniversity.edu.in'`);
      if (!rows.length) {
        console.error('No demo accounts yet — run without --otp-only first.');
        process.exit(1);
      }
      for (const row of rows) ids[row.email] = row.id;
    }
    for (const account of (OTP_ONLY ? [] : ACCOUNTS)) {
      const hash = await bcrypt.hash(account.password, rounds);
      const { rows } = await client.query(
        `insert into users (name, email, password_hash, role, is_email_verified, email_verified_at, status)
         values ($1, $2, $3, $4, true, now(), 'active')
         on conflict (lower(email)) do update
            set name = excluded.name,
                password_hash = excluded.password_hash,
                role = excluded.role,
                is_email_verified = true,
                email_verified_at = coalesce(users.email_verified_at, now()),
                status = 'active'
         returning id`,
        [account.name, account.email, hash, account.role]
      );
      ids[account.email] = rows[0].id;
    }

    // ---- listings -----------------------------------------------------------
    let created = 0;
    for (const item of (OTP_ONLY ? [] : ITEMS)) {
      const { rows: found } = await client.query(
        `select id from items where owner_id = $1 and title = $2`,
        [ids[item.owner], item.title]
      );
      if (found.length) continue;
      await client.query(
        `insert into items (owner_id, type, title, category, description, location, occurred_on, status, moderation_status, expires_at)
         values ($1, $2, $3, $4, $5, $6, current_date - 2, 'open', 'approved', now() + interval '60 days')`,
        [ids[item.owner], item.type, item.title, item.category, item.description, item.location]
      );
      created += 1;
    }

    // ---- one claim, so the claims screens have something ---------------------
    const { rows: wallet } = OTP_ONLY
      ? { rows: [] }
      : await client.query(`select id from items where title = 'Brown leather wallet' limit 1`);
    if (wallet.length) {
      await client.query(
        `insert into claims (item_id, claimant_id, message, status)
         select $1, $2, $3, 'pending'
          where not exists (
            select 1 from claims where item_id = $1 and claimant_id = $2 and status in ('pending', 'approved')
          )`,
        [wallet[0].id, ids['demo.vikram@saiuniversity.edu.in'],
        'It has a small engraving of the initials V.I. on the inner flap, and a library card for this campus.']
      );
    }

    // ---- a known one-time code ---------------------------------------------
    let otpNote = 'skipped (--no-otp)';
    if (!NO_OTP) {
      const targets = onlyEmail
        ? Object.entries(ids).map(([email, id]) => ({ email, id, role: email.includes('admin') ? 'admin' : 'student' }))
        : ACCOUNTS.map((a) => ({ ...a, id: ids[a.email] }));
      for (const account of targets) {
        const purpose = onlyPurpose || (account.role === 'admin' ? 'admin_login' : 'login');
        // Replace whatever is live rather than adding a second row: signing in
        // mints a fresh random code, and this is how you get the demo one back.
        const updated = await client.query(
          `update otp_codes
              set code_hash = $3,
                  expires_at = now() + ($4 || ' minutes')::interval,
                  attempts = 0,
                  consumed_at = null
            where user_id = $1 and purpose = $2 and consumed_at is null`,
          [account.id, purpose, hashCode(DEMO_CODE, purpose), String(OTP_MINUTES)]
        );
        if (!updated.rowCount) {
          await client.query(
            `insert into otp_codes (user_id, purpose, code_hash, expires_at, max_attempts)
             values ($1, $2, $3, now() + ($4 || ' minutes')::interval, 5)`,
            [account.id, purpose, hashCode(DEMO_CODE, purpose), String(OTP_MINUTES)]
          );
        }
      }
      otpNote = `${DEMO_CODE} (valid ${OTP_MINUTES} minutes, single use)`;
    }

    // ---- summary ------------------------------------------------------------
    console.log('\nDemo data ready.\n');
    console.log('  role     email                                  password');
    console.log('  ' + '-'.repeat(72));
    for (const a of ACCOUNTS) {
      console.log(`  ${a.role.padEnd(8)} ${a.email.padEnd(36)} ${a.password}`);
    }
    console.log(`\n  one-time code : ${otpNote}`);
    console.log(`  purpose       : login for students, admin_login for the administrator`);
    console.log(`  listings      : ${ITEMS.length} (${created} created just now)`);
    console.log('\n  Sign in: POST /api/auth/login → verify-otp with the code above.');
    console.log('  Admin  : POST /api/auth/admin/login → verify-otp with purpose admin_login.\n');
  }
}

module.exports = { seedDemo, ACCOUNTS, ITEMS, DEMO_CODE };

// Run as a CLI (require.main is undefined when imported by a test).
if (require.main === module) {
  (async () => {
    if (!process.env.DATABASE_URL) {
      console.error('DATABASE_URL must be set (copy it from the Render environment).');
      process.exit(1);
    }
    assertRealDatabaseUrl(process.env.DATABASE_URL);
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl,
      connectionTimeoutMillis: 15000,
    });
    await client.connect();
    try {
      await seedDemo(client);
    } finally {
      await client.end();
    }
  })().catch((err) => {
    console.error('seed failed:', err.message);
    process.exit(1);
  });
}
