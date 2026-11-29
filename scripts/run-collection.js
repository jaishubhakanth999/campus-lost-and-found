#!/usr/bin/env node
'use strict';

/**
 * Runs the Postman collection against a local instance, exactly as Postman
 * would, so "it passes" is a claim backed by an execution rather than a hope.
 *
 *   node scripts/run-collection.js
 *
 * Boots PGlite, applies the migrations, seeds the demo data, then walks every
 * request in order: substitutes {{variables}}, sends the body, saves whatever
 * the request's own test script would save (token, itemId, claimId), and checks
 * the status against x-expected-status.
 *
 * Signing in mints a fresh OTP, so before each Verify the runner re-stamps 246810
 * — the same thing `npm run seed:demo -- --otp-only` does by hand.
 */

const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.APP_URL = 'https://campusconnect.test';
process.env.JWT_SECRET = 'runner-secret-that-is-long-enough-123456';
process.env.OTP_PEPPER = 'runner-pepper-that-is-long-enough-123456';
process.env.ALLOWED_EMAIL_DOMAINS = 'saiuniversity.edu.in';
process.env.MAIL_TRANSPORT = 'capture';
process.env.STORAGE_DRIVER = 'local';
process.env.LOCAL_UPLOAD_DIR = 'tmp/runner-uploads';
process.env.DATABASE_SSL = 'false';
process.env.LOG_LEVEL = 'silent';
process.env.BCRYPT_ROUNDS = '4';

const { startDb, stopDb, loadApp, request } = require('../tests/helpers/db');
const { query } = require('../src/db/pool');
const { seedDemo, DEMO_CODE } = require('./seed-demo');

const COLLECTION = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, '..', 'postman', 'CampusConnect-API.postman_collection.json');

function substitute(value, vars) {
  return String(value).replace(/\{\{(\w+)\}\}/g, (m, key) => (vars[key] !== undefined ? vars[key] : m));
}

(async () => {
  const collection = JSON.parse(fs.readFileSync(COLLECTION, 'utf8'));

  const vars = {
    otpCode: DEMO_CODE,
    ownerEmail: 'demo.asha@saiuniversity.edu.in',
    ownerPassword: 'DemoStudent#2026',
    claimantEmail: 'demo.vikram@saiuniversity.edu.in',
    claimantPassword: 'DemoStudent#2026',
    adminEmail: 'demo.admin@saiuniversity.edu.in',
    adminPassword: 'DemoAdmin#2026',
    today: new Date().toISOString().slice(0, 10),
    handoverAt: new Date(Date.now() + 86400000).toISOString(),
  };

  // Only seed when the collection actually signs in; the public/401 collection
  // needs no accounts at all.
  const needsAccounts = JSON.stringify(collection).includes('/verify-otp');
  await startDb();
  if (needsAccounts) await seedDemo({ query });
  const app = loadApp();

  let pass = 0;
  const failures = [];

  for (const folder of collection.item) {
    console.log(`\n${folder.name}`);
    for (const item of folder.item) {
      const r = item.request;
      const method = r.method.toLowerCase();
      const rawPath = substitute(r.url.raw.replace(/^https?:\/\/[^/]+/, ''), vars);
      const expected = item['x-expected-status'] || [200, 201];

      // A verify step needs a live code: signing in supersedes whatever the seed set.
      const bodyText = r.body && r.body.mode === 'raw' ? substitute(r.body.raw, vars) : null;
      if (rawPath === '/api/auth/verify-otp' && bodyText) {
        const parsed = JSON.parse(bodyText);
        await seedDemo({ query }, { otpOnly: true, email: parsed.email, purpose: parsed.purpose });
      }

      let call = request(app)[method](rawPath);
      const token =
        r.auth && r.auth.type === 'bearer' ? substitute(r.auth.bearer[0].value, vars) : null;
      if (token) call = call.set('Authorization', `Bearer ${token}`);

      if (r.body && r.body.mode === 'raw') call = call.send(JSON.parse(bodyText));
      if (r.body && r.body.mode === 'formdata') {
        for (const field of r.body.formdata) {
          if (field.type === 'text') call = call.field(field.key, substitute(field.value, vars));
        }
      }

      const res = await call;
      const ok = expected.includes(res.status);

      // what the request's own test script would have saved
      const b = res.body || {};
      if (b.token && rawPath.endsWith('/verify-otp')) {
        const email = bodyText ? JSON.parse(bodyText).email : '';
        if (email === vars.adminEmail) vars.adminToken = b.token;
        else if (email === vars.claimantEmail) vars.claimantToken = b.token;
        else vars.token = b.token;
      }
      if (b.item && b.item.id && rawPath === '/api/items' && method === 'post') {
        if (!vars.itemId) vars.itemId = b.item.id;
        else vars.moderatedItemId = b.item.id;
      }
      if (b.claim && b.claim.id) vars.claimId = b.claim.id;
      if (b.links && b.links[0] && b.links[0].key) vars.evidenceKey = b.links[0].key;
      if (b.users && b.users[0] && b.users[0].id) vars.userId = b.users[0].id;
      if (b.sessions && b.sessions[0] && b.sessions[0].id) vars.sessionId = b.sessions[0].id;

      if (ok) {
        pass += 1;
        console.log(`  ✓ ${String(res.status).padEnd(3)} ${item.name}`);
      } else {
        failures.push({ folder: folder.name, name: item.name, expected, got: res.status, body: JSON.stringify(b).slice(0, 200) });
        console.log(`  ✗ ${String(res.status).padEnd(3)} ${item.name}   (expected ${expected.join('/')})`);
      }
    }
  }

  const total = collection.item.reduce((n, f) => n + f.item.length, 0);
  console.log(`\n${pass}/${total} requests matched their expected status`);

  if (failures.length) {
    console.log('\nFAILURES');
    for (const f of failures) {
      console.log(`  ${f.folder} · ${f.name}`);
      console.log(`    expected ${f.expected.join('/')}  got ${f.got}`);
      console.log(`    ${f.body}`);
    }
  }

  await stopDb();
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('runner failed:', err.stack);
  process.exit(1);
});
