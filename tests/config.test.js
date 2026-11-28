'use strict';

/**
 * Configuration: what must stop the process, and what must only warn.
 *
 * Getting this boundary wrong is expensive in both directions — a missing
 * DATABASE_URL must fail fast, but a missing mail key must not black out the
 * public gallery.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConfig } = require('../src/config/env');

const base = {
  NODE_ENV: 'production',
  APP_URL: 'https://campus.example.edu',
  DATABASE_URL: 'postgres://user:pass@host:5432/db',
  DATABASE_SSL: 'true',
  JWT_SECRET: 'k'.repeat(48),
  OTP_PEPPER: 'p'.repeat(48),
  ALLOWED_EMAIL_DOMAINS: 'saiuniversity.edu.in',
};

test('a missing database URL stops the process', () => {
  const env = { ...base };
  delete env.DATABASE_URL;
  assert.throws(() => buildConfig(env), /DATABASE_URL/);
});

test('a missing JWT secret stops the process', () => {
  const env = { ...base };
  delete env.JWT_SECRET;
  assert.throws(() => buildConfig(env), /JWT_SECRET/);
});

test('brevo without a key boots, with a warning that names the variable', () => {
  const cfg = buildConfig({ ...base, MAIL_TRANSPORT: 'brevo' });
  assert.equal(cfg.MAIL_TRANSPORT, 'brevo');
  assert.equal(cfg.warnings.length, 1);
  assert.match(cfg.warnings[0], /BREVO_API_KEY/);
  assert.match(cfg.warnings[0], /cannot be emailed/);
});

test('brevo with a key produces no warning', () => {
  const cfg = buildConfig({ ...base, MAIL_TRANSPORT: 'brevo', BREVO_API_KEY: 'xkeysib-test' });
  assert.deepEqual(cfg.warnings, []);
});

test('smtp lists every missing variable in one warning', () => {
  const cfg = buildConfig({ ...base, MAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp-relay.brevo.com' });
  assert.equal(cfg.warnings.length, 1);
  for (const key of ['SMTP_PORT', 'SMTP_USER', 'SMTP_PASS']) {
    assert.match(cfg.warnings[0], new RegExp(key));
  }
  assert.doesNotMatch(cfg.warnings[0], /SMTP_HOST/);
});

test('production still refuses a non-https APP_URL and a dev JWT secret', () => {
  assert.throws(() => buildConfig({ ...base, APP_URL: 'http://insecure.example.edu' }), /https/);
  assert.throws(() => buildConfig({ ...base, JWT_SECRET: 'dev-' + 'k'.repeat(40) }), /development JWT_SECRET/);
});
