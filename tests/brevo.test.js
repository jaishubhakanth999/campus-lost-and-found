'use strict';

/**
 * The Brevo HTTPS transport: request shape, error mapping and verification.
 * Nothing here touches the network — fetch is stubbed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  NODE_ENV: 'test',
  APP_URL: 'https://campusconnect.test',
  DATABASE_URL: 'postgres://unused@127.0.0.1:5432/unused',
  DATABASE_SSL: 'false',
  JWT_SECRET: 'x'.repeat(48),
  OTP_PEPPER: 'y'.repeat(48),
  ALLOWED_EMAIL_DOMAINS: 'saiuniversity.edu.in',
  MAIL_TRANSPORT: 'brevo',
  MAIL_FROM: 'CampusConnect <no-reply@saiuniversity.edu.in>',
  BREVO_API_KEY: 'xkeysib-TESTKEY',
  STORAGE_DRIVER: 'local',
  LOCAL_UPLOAD_DIR: 'tmp/brevo-test-uploads',
  LOG_LEVEL: 'silent',
});

const calls = [];
let nextResponse = { ok: true, status: 201, text: async () => '{"messageId":"<abc@brevo>"}' };

global.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), method: options.method || 'GET', headers: options.headers || {}, body: options.body });
  return nextResponse;
};

const mailer = require('../src/services/mailer');

test.beforeEach(() => {
  calls.length = 0;
  nextResponse = { ok: true, status: 201, text: async () => '{"messageId":"<abc@brevo>"}' };
});

test('sends through Brevo with the api-key header and a split sender', async () => {
  const result = await mailer.send({ to: 'student@saiuniversity.edu.in', subject: 'Your code', html: '<p>123456</p>', text: '123456' });
  assert.equal(result.ok, true);
  assert.equal(result.messageId, '<abc@brevo>');

  const call = calls[0];
  assert.equal(call.url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(call.method, 'POST');
  assert.equal(call.headers['api-key'], 'xkeysib-TESTKEY');

  const body = JSON.parse(call.body);
  assert.deepEqual(body.sender, { name: 'CampusConnect', email: 'no-reply@saiuniversity.edu.in' });
  assert.deepEqual(body.to, [{ email: 'student@saiuniversity.edu.in' }]);
  assert.equal(body.subject, 'Your code');
  assert.equal(body.htmlContent, '<p>123456</p>');
  assert.equal(body.textContent, '123456');
});

test('the From header is split into Brevo sender name and address', () => {
  const parse = mailer._parseSender;
  assert.deepEqual(parse('CampusConnect <no-reply@saiuniversity.edu.in>'), {
    name: 'CampusConnect',
    email: 'no-reply@saiuniversity.edu.in',
  });
  assert.deepEqual(parse('plain@saiuniversity.edu.in'), { email: 'plain@saiuniversity.edu.in' });
  assert.deepEqual(parse('  Spaced Name   <a@b.edu> '), { name: 'Spaced Name', email: 'a@b.edu' });
  assert.deepEqual(parse(''), { email: '' });
});

test('a rejected send reports Brevo’s own message and fails', async () => {
  nextResponse = {
    ok: false,
    status: 400,
    text: async () => '{"code":"invalid_parameter","message":"sender not valid"}',
  };
  const result = await mailer.send({ to: 'a@b.edu', subject: 's', html: '<p>x</p>', text: 'x' });
  assert.equal(result.ok, false);
  assert.match(result.error, /400/);
  assert.match(result.error, /sender not valid/);
});

test('verifyTransport checks the API key without sending mail', async () => {
  nextResponse = { ok: true, status: 200, text: async () => '{"companyName":"Sai University","email":"it@saiuniversity.edu.in"}', json: async () => ({ companyName: 'Sai University', email: 'it@saiuniversity.edu.in' }) };
  const result = await mailer.verifyTransport();
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/account');
  assert.equal(calls[0].headers['api-key'], 'xkeysib-TESTKEY');
});

test('verifyTransport fails loudly on a bad key', async () => {
  nextResponse = { ok: false, status: 401, text: async () => '{"message":"Key not found"}' };
  const result = await mailer.verifyTransport();
  assert.equal(result.ok, false);
  assert.match(result.error, /401|Key not found/);
});
