'use strict';

/**
 * The /uploads mount must serve public images and nothing else.
 *
 * Regression for a confirmed leak: the guard tested req.path while it was still
 * percent-encoded, so /uploads/%70rivate/… , /uploads/./private/… and
 * /uploads/PUBLIC/../private/… all reached express.static, which decoded the path
 * and returned the file.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startDb, stopDb, loadApp, request } = require('./helpers/db');

let app;
const ROOT = path.resolve(process.env.LOCAL_UPLOAD_DIR || 'tmp/uploads');

test.before(async () => {
  await startDb();
  app = loadApp();
  fs.mkdirSync(path.join(ROOT, 'public', '2026', '11'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'private', '2026', '11'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'public', '2026', '11', 'gallery.webp'), 'PUBLIC-IMAGE');
  fs.writeFileSync(path.join(ROOT, 'private', '2026', '11', 'evidence.webp'), 'PRIVATE-EVIDENCE');
});
test.after(async () => { await stopDb(); });

test('a public gallery image is served', async () => {
  const res = await request(app).get('/uploads/public/2026/11/gallery.webp');
  assert.equal(res.status, 200);
  assert.match(String(res.text || res.body), /PUBLIC-IMAGE/);
});

const attacks = [
  '/uploads/private/2026/11/evidence.webp',
  '/uploads/%70rivate/2026/11/evidence.webp',
  '/uploads/%2570rivate/2026/11/evidence.webp',
  '/uploads/./private/2026/11/evidence.webp',
  '/uploads//private/2026/11/evidence.webp',
  '/uploads/public/../private/2026/11/evidence.webp',
  '/uploads/PUBLIC/../private/2026/11/evidence.webp',
  '/uploads/public/../../private/2026/11/evidence.webp',
  '/uploads/%2e%2e/private/2026/11/evidence.webp',
  '/uploads/public%2f..%2fprivate/2026/11/evidence.webp',
];

for (const url of attacks) {
  test(`private evidence is not served via ${url}`, async () => {
    const res = await request(app).get(url);
    const body = String(res.text || res.body || '');
    assert.equal(body.includes('PRIVATE-EVIDENCE'), false, `leaked via ${url}`);
    assert.notEqual(res.status, 200, `served via ${url}`);
  });
}

test('an ordinary 404 is still a 404, not a crash', async () => {
  const res = await request(app).get('/uploads/public/2026/11/missing.webp');
  assert.equal(res.status, 404);
});
