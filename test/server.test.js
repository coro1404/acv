const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const sharp = require('sharp');
const { solveChallenge } = require('altcha-lib');
const { deriveKey: pbkdf2DeriveKey } = require('altcha-lib/algorithms/pbkdf2');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const UPLOADS_DIR = path.join(ROOT, 'uploads');

const BACKUP_FILES = ['card.json', 'tokens.json', 'stats.json', 'pgp-key.asc'];
const backups = new Map();

function saveBackups() {
  for (const name of BACKUP_FILES) {
    const p = path.join(DATA_DIR, name);
    backups.set(name, fs.existsSync(p) ? fs.readFileSync(p) : null);
  }
}

function restoreBackups() {
  for (const [name, content] of backups.entries()) {
    const p = path.join(DATA_DIR, name);
    if (content === null) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } else {
      fs.writeFileSync(p, content);
    }
  }
  for (const ext of ['.jpg', '.png', '.webp']) {
    const p = path.join(UPLOADS_DIR, 'profileImage' + ext);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

function generateBase32Secret() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = crypto.randomBytes(20);
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) {
    out += alphabet[parseInt(bits.slice(i, i + 5), 2)];
  }
  return out;
}

function computeTotp(base32Secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32Secret) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const key = Buffer.from(bytes);
  const buf = Buffer.alloc(8);
  let step = Math.floor(Date.now() / 30000);
  for (let i = 7; i >= 0; i -= 1) { buf[i] = step & 0xff; step = Math.floor(step / 256); }
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

async function waitForServer(baseUrl, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(baseUrl + '/healthz');
      if (r.ok) return;
    } catch (_) { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server did not start in time');
}

test('production exits non-zero without ADMIN_PASSWORD or ADMIN_PASSWORD_HASH', async () => {
  const exitCode = await new Promise((resolve) => {
    const p = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'production', ADMIN_PASSWORD: '', ADMIN_PASSWORD_HASH: '', PORT: '18760' }
    });
    p.on('exit', resolve);
  });
  assert.equal(exitCode, 1);
});

test('full security, ALTCHA v2, reveal, tokens, PGP, OG, WebP, and vCard suite', async () => {
  saveBackups();
  const port = 18761;
  const base = 'http://127.0.0.1:' + port;
  const salt = crypto.randomBytes(16);
  const password = 'strong-scrypt-password-42!';
  const hashHex = crypto.scryptSync(password, salt, 32).toString('hex');
  const pwHashEnv = 'scrypt$' + salt.toString('hex') + '$' + hashHex;
  const totpSecret = generateBase32Secret();

  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ADMIN_PASSWORD: '',
      ADMIN_PASSWORD_HASH: pwHashEnv,
      ADMIN_TOTP_SECRET: totpSecret,
      SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      PORT: String(port),
      TRUST_PROXY: '0'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitForServer(base);

    // Healthz + security headers
    let r = await fetch(base + '/healthz');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-powered-by'), null);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');

    // Unknown route -> 404
    r = await fetch(base + '/nonexistent');
    assert.equal(r.status, 404);
    r = await fetch(base + '/api/nonexistent');
    assert.equal(r.status, 404);

    // Auth info reports totpRequired=true
    r = await fetch(base + '/api/admin/auth-info');
    const authInfo = await r.json();
    assert.equal(authInfo.totpRequired, true);
    assert.equal(authInfo.authenticated, false);

    // Reject missing TOTP
    r = await fetch(base + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    assert.equal(r.status, 401);

    // Cross-origin CSRF rejection
    r = await fetch(base + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: JSON.stringify({ password, totp: computeTotp(totpSecret) })
    });
    assert.equal(r.status, 403);

    // Valid scrypt + TOTP login
    r = await fetch(base + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, totp: computeTotp(totpSecret) })
    });
    assert.equal(r.status, 200);
    const adminCookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    assert.match(adminCookie, /acv\.sid=/);

    // Upload valid PNG -> generates WebP sibling
    const pngBuf = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 30, g: 90, b: 180, alpha: 1 } } }).png().toBuffer();
    const fd = new FormData();
    fd.append('profileImage', new Blob([pngBuf], { type: 'image/png' }), 'me.png');
    r = await fetch(base + '/api/admin/upload', { method: 'POST', headers: { Cookie: adminCookie }, body: fd });
    assert.equal(r.status, 200);
    assert.equal(fs.existsSync(path.join(UPLOADS_DIR, 'profileImage.webp')), true);

    // Content negotiation returns WebP when Accept includes image/webp
    r = await fetch(base + '/uploads/profileImage.png', { headers: { Accept: 'image/webp,image/png' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/webp');

    // Rotate ALTCHA secret server-side (never returned in plaintext)
    r = await fetch(base + '/api/admin/altcha-secret', { method: 'POST', headers: { Cookie: adminCookie } });
    assert.equal(r.status, 200);
    const rot = await r.json();
    assert.equal(rot.hasAltchaSecret, true);
    assert.equal('altchaSecret' in rot, false);

    // Save PGP key
    const fakePgp = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nTESTKEYDATA\n-----END PGP PUBLIC KEY BLOCK-----';
    r = await fetch(base + '/api/admin/pgp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ key: fakePgp })
    });
    assert.equal(r.status, 200);

    // Update card with actions-mode ALTCHA v2, EN overrides, workPhone, fax, note, indexing, vCard 4.0
    r = await fetch(base + '/api/admin/card', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        defaultLang: 'de',
        firstName: 'Max; Test',
        lastName: 'Müller\nEVIL:1',
        company: 'Acme GmbH',
        jobTitle: 'Entwickler',
        jobTitleEn: 'Developer',
        claim: 'Hallo Welt',
        claimEn: 'Hello World',
        email: 'max@acme.test',
        privateEmail: 'home@acme.test',
        phone: '+49 170 111111',
        workPhone: '+49 30 222222',
        fax: '+49 30 333333',
        note: 'Nice meeting you!',
        vcardVersion: '4.0',
        website: 'https://acme.test',
        street: 'Testweg 1',
        zip: '10115',
        city: 'Berlin',
        country: 'Deutschland',
        birthday: '29.02',
        allowIndexing: true,
        altchaProtected: true,
        altchaMode: 'actions',
        altchaSecret: '', // must keep rotated secret
        socials: [
          { service: 'bluesky', url: 'https://bsky.app/profile/test' },
          { service: 'whatsapp', url: 'https://wa.me/491709998887' }
        ],
        colorScheme: { primary: '#0f172a', secondary: '#1e293b', accent: '#3b82f6', text: '#f1f5f9', textMuted: '#94a3b8' }
      })
    });
    assert.equal(r.status, 200);
    const saved = await r.json();
    assert.equal(saved.hasAltchaSecret, true);
    assert.equal('altchaSecret' in saved, false);

    // Actions mode: / is public with OG image + JSON-LD, NO plaintext email/phone/privateEmail!
    r = await fetch(base + '/');
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /api\/og-image\.png/);
    assert.match(html, /application\/ld\+json/);
    assert.equal(html.includes('max@acme.test'), false);
    assert.equal(html.includes('home@acme.test'), false);
    assert.equal(html.includes('170 111111'), false);
    assert.equal(html.includes('491709998887'), false);

    // Public /api/card strips WhatsApp URL and marks it protected
    r = await fetch(base + '/api/card');
    const pubCard = await r.json();
    const waEntry = pubCard.socials.find((s) => s.service === 'whatsapp');
    assert.deepEqual(waEntry, { service: 'whatsapp', url: '', protected: true });
    assert.equal(pubCard.socials.find((s) => s.service === 'bluesky').url, 'https://bsky.app/profile/test');

    // Reveal WhatsApp without ALTCHA returns 403 altchaRequired=true
    r = await fetch(base + '/api/contact/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'social:whatsapp' })
    });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).altchaRequired, true);

    // OG image returns valid PNG
    r = await fetch(base + '/api/og-image.png');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');

    // Public manifest.webmanifest
    r = await fetch(base + '/manifest.webmanifest');
    assert.equal(r.status, 200);

    // Public PGP key download
    r = await fetch(base + '/api/pgp');
    assert.equal(r.status, 200);
    assert.match(await r.text(), /BEGIN PGP PUBLIC KEY BLOCK/);

    // Reveal without ALTCHA returns 403 altchaRequired=true
    r = await fetch(base + '/api/contact/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'email' })
    });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).altchaRequired, true);

    // Solve ALTCHA v2 PBKDF2/SHA-256 challenge and reveal email
    r = await fetch(base + '/api/altcha-challenge');
    assert.equal(r.status, 200);
    const ch = await r.json();
    assert.equal(ch.parameters.algorithm, 'PBKDF2/SHA-256');
    const sol = await solveChallenge({ challenge: ch, deriveKey: pbkdf2DeriveKey });
    assert.ok(sol);
    const altchaB64 = Buffer.from(JSON.stringify({ challenge: ch, solution: sol })).toString('base64');

    r = await fetch(base + '/api/contact/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'email', altcha: altchaB64 })
    });
    assert.equal(r.status, 200);
    const revealData = await r.json();
    assert.equal(revealData.value, 'max@acme.test');
    const gateCookie = r.headers.getSetCookie().find((c) => c.startsWith('acv_gate=')).split(';')[0];

    // Replay of same ALTCHA v2 payload rejected with 409
    r = await fetch(base + '/api/altcha-gate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: 'altcha=' + encodeURIComponent(altchaB64)
    });
    assert.equal(r.status, 409);

    // Reveal WhatsApp with gate cookie returns the real wa.me URL
    r = await fetch(base + '/api/contact/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: gateCookie },
      body: JSON.stringify({ field: 'social:whatsapp' })
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).value, 'https://wa.me/491709998887');

    // vCard 4.0 download with gate cookie uses slug filename & RFC 6350 syntax
    r = await fetch(base + '/api/vcard', { headers: { Cookie: gateCookie } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /max-test-mueller-evil-1\.vcf/);
    const vcf = await r.text();
    assert.match(vcf, /VERSION:4\.0/);
    assert.match(vcf, /TEL;VALUE=uri;TYPE=work:tel:\+4930222222/);
    assert.match(vcf, /EMAIL;TYPE=home:home@acme\.test/);
    assert.match(vcf, /BDAY:--02-29/);
    assert.match(vcf, /NOTE:Nice meeting you!/);
    assert.equal(vcf.includes('\r\nEVIL:1'), false);

    // Create NFC / event share token -> bypasses ALTCHA!
    r = await fetch(base + '/api/admin/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ label: 'Test Conference', expiresHours: 24, bypassCaptcha: true })
    });
    assert.equal(r.status, 201);
    const tok = await r.json();

    r = await fetch(base + '/c/' + tok.token, { redirect: 'manual' });
    assert.equal(r.status, 302);
    const passCookie = r.headers.getSetCookie().find((c) => c.startsWith('acv_pass=')).split(';')[0];

    // Reveal works with passCookie without ALTCHA!
    r = await fetch(base + '/api/contact/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: passCookie },
      body: JSON.stringify({ field: 'workPhone' })
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).value, '+49 30 222222');

    // Stats incremented
    r = await fetch(base + '/api/admin/stats', { headers: { Cookie: adminCookie } });
    const stats = await r.json();
    assert.ok(stats.cardViews >= 1);
    assert.ok(stats.vcardDownloads >= 1);

    // Delete uploaded image removes original + WebP
    r = await fetch(base + '/api/admin/image/profileImage', { method: 'DELETE', headers: { Cookie: adminCookie } });
    assert.equal(r.status, 200);
    assert.equal(fs.existsSync(path.join(UPLOADS_DIR, 'profileImage.png')), false);
    assert.equal(fs.existsSync(path.join(UPLOADS_DIR, 'profileImage.webp')), false);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => proc.once('exit', r));
    restoreBackups();
  }
});
