const test = require('node:test');
const assert = require('node:assert/strict');
const { startDb, stopDb, loadApp, request } = require('./helpers/db');
const mailer = require('../src/services/mailer');
const { query } = require('../src/db/pool');

let app;
test.before(async () => { await startDb(); app = loadApp(); });
test.after(async () => { await stopDb(); });

test('a mail failure surfaces as 503 and leaves no usable code behind', async () => {
  const original = mailer.send;
  mailer.send = async () => ({ ok: false, error: 'smtp down', transport: 'smtp', status: 535 });
  try {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Mail Down', email: 'maildown@saiuniversity.edu.in', password: 'CampusLife#2026' });
    assert.equal(res.status, 503, JSON.stringify(res.body));
    assert.match(res.body.error.message, /could not send the email/i);

    const codes = await query(`select count(*)::int n from otp_codes where user_id = (select id from users where email=$1)`, ['maildown@saiuniversity.edu.in']);
    assert.equal(codes.rows[0].n, 0, 'the undelivered code must be removed');

    const events = await query(`select outcome, reason from auth_events where email=$1 and event='otp_sent'`, ['maildown@saiuniversity.edu.in']);
    assert.equal(events.rows[0].outcome, 'failure');
    // the reason must name the transport and the provider's status, otherwise
    // the audit row says nothing about why mail failed
    assert.equal(events.rows[0].reason, 'mail delivery failed (smtp 535)');
  } finally {
    mailer.send = original;
  }
});

test('with mail working, the same request returns the OTP screen', async () => {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Mail Works', email: 'mailworks@saiuniversity.edu.in', password: 'CampusLife#2026' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.otpRequired, true);
  const codes = await query(`select count(*)::int n from otp_codes where user_id = (select id from users where email=$1)`, ['mailworks@saiuniversity.edu.in']);
  assert.equal(codes.rows[0].n, 1);
});
