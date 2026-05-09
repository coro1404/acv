const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const compression = require('compression');
const multer = require('multer');
const cookieSession = require('cookie-session');
const cookieParser = require('cookie-parser');
const QRCode = require('qrcode');
const sharp = require('sharp');
const { createChallenge, verifySolution } = require('altcha-lib/v1');

const PORT = process.env.PORT || 7766;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';
const DATA_PATH = path.join(__dirname, 'data', 'card.json');
const UPLOADS_PATH = path.join(__dirname, 'uploads');
const GATE_COOKIE_NAME = 'acv_gate';
const GATE_COOKIE_MAX_AGE_MS = 30 * 60 * 1000; // 30 Minuten
const ALTCHA_REPLAY_TTL_MS = 10 * 60 * 1000; // 10 Minuten
const ALTCHA_REPLAY_CACHE_MAX = 10000;
const ALTCHA_DEBUG = process.env.ALTCHA_DEBUG === '1';

const app = express();
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Globales Request-Logging (sichtbar in docker compose logs)
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - startedAt;
    const status = res.statusCode;
    const level = status >= 500 ? 'ERROR' : (status >= 400 ? 'WARN' : 'INFO');
    const ip = req.headers['x-forwarded-for'] || req.ip || '-';
    const ua = (req.get('user-agent') || '-').replace(/\s+/g, ' ').slice(0, 180);
    console.log(
      '[' + level + '] ' +
      req.method + ' ' + req.originalUrl +
      ' -> ' + status + ' ' + ms + 'ms' +
      ' ip=' + ip +
      ' ua="' + ua + '"'
    );
  });
  next();
});

// ALTCHA Client-Debug (nur Logging, keine sensitiven Daten speichern)
app.post('/api/altcha-client-log', express.json({ limit: '200kb' }), (req, res) => {
  if (!ALTCHA_DEBUG) return res.status(204).end();
  const body = req.body || {};
  const event = String(body.event || 'unknown');
  const detail = body.detail && typeof body.detail === 'object' ? body.detail : {};
  const safe = {
    state: detail.state || null,
    message: detail.message || null,
    payloadLength: typeof detail.payloadLength === 'number' ? detail.payloadLength : null,
    href: detail.href || null
  };
  console.log('[ALTCHA-CLIENT] event=' + event + ' detail=' + JSON.stringify(safe));
  res.status(204).end();
});

app.use(cookieSession({
  name: 'acv.sid',
  secret: process.env.SESSION_SECRET || ADMIN_PASSWORD + '-session-secret',
  maxAge: 24 * 60 * 60 * 1000,
  httpOnly: true,
  sameSite: 'lax'
}));

if (!fs.existsSync(path.dirname(DATA_PATH))) fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
if (!fs.existsSync(UPLOADS_PATH)) fs.mkdirSync(UPLOADS_PATH, { recursive: true });

const usedAltchaPayloads = new Map();

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_PATH),
  filename: (req, file, cb) => {
    const ext = (file.mimetype === 'image/png') ? '.png' : '.jpg';
    cb(null, file.fieldname + ext);
  }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

const DEFAULT_CARD = {
  headerImage: '',
  profileImage: '',
  companyLogo: '',
  profileImagePosition: 'center',
  profileImageShape: 'round',
  allowIndexing: false,
  claim: 'Ihre digitale Visitenkarte',
  firstName: 'Max',
  lastName: 'Mustermann',
  company: 'Muster GmbH',
  companyPostal: '',
  jobTitle: 'Geschäftsführer',
  email: 'max@example.com',
  privateEmail: '',
  phone: '+49 171 12345678',
  website: 'https://example.com',
  street: 'Musterstraße 1',
  city: 'Berlin',
  zip: '10115',
  country: 'Deutschland',
  location: '',
  birthday: '',
  colorScheme: { primary: '#1a1a2e', secondary: '#16213e', accent: '#0f3460', text: '#eaeaea', textMuted: '#a0a0a0' },
  socials: [{ service: 'linkedin', url: '' }, { service: 'mastodon', url: '' }, { service: 'signal', url: '' }, { service: 'x', url: '' }, { service: 'github', url: '' }, { service: 'website', url: '' }],
  altchaProtected: false,
  altchaSecret: ''
};

function loadCard() {
  try {
    const raw = fs.readFileSync(DATA_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed.altchaProtected === 'undefined') {
      parsed.altchaProtected = !!parsed.vcardTurnstileProtected;
    }
    if (!parsed.altchaSecret && parsed.turnstileSecretKey) {
      parsed.altchaSecret = parsed.turnstileSecretKey;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

function ensureCard() {
  if (!loadCard()) {
    saveCard(DEFAULT_CARD);
  }
}

function signGateCookie(secret, maxAgeMs) {
  const payload = { v: 1, exp: Date.now() + maxAgeMs };
  const str = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', secret).update(str).digest('hex');
  return Buffer.from(str, 'utf8').toString('base64url') + '.' + sig;
}

function verifyGateCookie(secret, cookie) {
  if (!cookie || !secret) return false;
  const parts = cookie.split('.');
  if (parts.length !== 2) return false;
  try {
    const str = Buffer.from(parts[0], 'base64url').toString('utf8');
    const payload = JSON.parse(str);
    if (payload.v !== 1 || payload.exp < Date.now()) return false;
    const expected = crypto.createHmac('sha256', secret).update(str).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(parts[1], 'hex'), Buffer.from(expected, 'hex'));
  } catch (e) {
    return false;
  }
}

function hasValidGateCookie(req, secret) {
  const cookie = req.cookies && req.cookies[GATE_COOKIE_NAME];
  return verifyGateCookie(secret, cookie);
}

function reqLogMeta(req) {
  const ip = req.headers['x-forwarded-for'] || req.ip || '-';
  const ua = (req.get('user-agent') || '-').replace(/\s+/g, ' ').slice(0, 180);
  return ' ip=' + ip + ' ua="' + ua + '"';
}

function pruneUsedAltchaPayloads(now) {
  if (usedAltchaPayloads.size === 0) return;
  const t = now || Date.now();
  for (const [hash, expiresAt] of usedAltchaPayloads.entries()) {
    if (expiresAt <= t) usedAltchaPayloads.delete(hash);
  }
  if (usedAltchaPayloads.size > ALTCHA_REPLAY_CACHE_MAX) {
    const overflow = usedAltchaPayloads.size - ALTCHA_REPLAY_CACHE_MAX;
    const keys = usedAltchaPayloads.keys();
    for (let i = 0; i < overflow; i += 1) {
      const n = keys.next();
      if (n.done) break;
      usedAltchaPayloads.delete(n.value);
    }
  }
}

function altchaPayloadHash(payload) {
  return crypto.createHash('sha256').update(payload || '').digest('hex');
}

function isAltchaPayloadReused(payload) {
  const now = Date.now();
  pruneUsedAltchaPayloads(now);
  const hash = altchaPayloadHash(payload);
  const expiresAt = usedAltchaPayloads.get(hash);
  return !!(expiresAt && expiresAt > now);
}

function rememberUsedAltchaPayload(payload) {
  const now = Date.now();
  const hash = altchaPayloadHash(payload);
  usedAltchaPayloads.set(hash, now + ALTCHA_REPLAY_TTL_MS);
  pruneUsedAltchaPayloads(now);
}

function isValidEmail(value) {
  if (!value || typeof value !== 'string') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function saveCard(data) {
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  res.status(401).json({ error: 'Nicht autorisiert' });
}

ensureCard();

// Crawler-Erkennung (User-Agent), um Social-Links nicht an Suchmaschinen auszuliefern
function isCrawler(req) {
  const ua = (req.get('User-Agent') || '').toLowerCase();
  return /googlebot|bingbot|slurp|duckduckbot|yandex|baiduspider|facebookexternalhit|twitterbot|rogerbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest|slackbot|vkshare|w3c_validator|whatsapp|sogou|applebot|petalbot/i.test(ua);
}

// Public: card data (for frontend; email/phone can be obfuscated client-side)
app.get('/api/card', (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  const publicUrl = (process.env.PUBLIC_URL || '').trim();
  let payload = { ...card, publicUrl: publicUrl || undefined };
  if (isCrawler(req) && payload.socials) {
    payload = { ...payload, socials: payload.socials.map(function (s) { return { service: s.service, url: '' }; }) };
  }
  delete payload.turnstileSecretKey;
  delete payload.altchaSecret;
  payload.altchaProtected = !!payload.altchaProtected;
  res.json(payload);
});

function parseBirthdayForVcard(str) {
  if (!str || typeof str !== 'string') return null;
  const s = str.trim().replace(/\s/g, '');
  const m = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/);
  if (!m) return null;
  const day = m[1].padStart(2, '0');
  const month = m[2].padStart(2, '0');
  const year = m[3];
  if (year) {
    const y = year.length === 2 ? (parseInt(year, 10) < 50 ? '20' + year : '19' + year) : year;
    return y + '-' + month + '-' + day;
  }
  return '--' + month + '-' + day;
}

async function buildVcard(card) {
  const fullName = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Contact';
  const orgName = (card.companyPostal && card.companyPostal.trim()) ? card.companyPostal.trim() : (card.company || '');
  const org = [orgName, card.jobTitle].filter(Boolean).join('; ');
  const adr = [card.street, card.city, card.zip, card.country].filter(Boolean).join('; ');
  let photo = '';
  if (card.profileImage) {
    const imgPath = path.join(UPLOADS_PATH, card.profileImage);
    if (fs.existsSync(imgPath)) {
      try {
        const buf = await sharp(imgPath)
          .resize(400, 400, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82 })
          .toBuffer();
        photo = '\nPHOTO;ENCODING=b;TYPE=JPEG:' + buf.toString('base64') + '\n';
      } catch (err) {
        console.error('vCard photo resize error:', err);
      }
    }
  }
  const bday = parseBirthdayForVcard(card.birthday);
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'FN:' + fullName,
    'N:' + (card.lastName || '') + ';' + (card.firstName || '') + ';;;',
    photo,
    'ORG:' + (org || ''),
    'TITLE:' + (card.jobTitle || ''),
    'TEL;TYPE=CELL:' + (card.phone || '').replace(/\s/g, ''),
    'EMAIL:' + (card.email || ''),
    card.privateEmail ? 'EMAIL;TYPE=HOME:' + card.privateEmail : null,
    'URL:' + (card.website || ''),
    'ADR;TYPE=WORK:;;' + (adr || '') + ';;;;',
    bday ? 'BDAY:' + bday : null,
    'END:VCARD'
  ].filter(Boolean);
  return lines.join('\n');
}

function sendVcard(res, vcard) {
  res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="contact.vcf"');
  res.send(vcard);
}

async function verifyAltchaPayload(payload, secret) {
  if (!payload || !secret) return false;
  try {
    const result = await verifySolution(payload, secret, false);
    if (ALTCHA_DEBUG) {
      console.log('[ALTCHA] verify(v1) result=' + !!result + ' payloadLength=' + String(payload || '').length);
    }
    return !!result;
  } catch (err) {
    console.error('ALTCHA verify error:', err);
    return false;
  }
}

// Public: vCard download. Bei aktivem Gate: GET nur mit gültigem Gate-Cookie; sonst wie bisher.
app.get('/api/vcard', async (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).send('Keine Karte konfiguriert');
  if (card.altchaProtected && card.altchaSecret) {
    if (!hasValidGateCookie(req, card.altchaSecret)) {
      return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
    }
  }
  const vcard = await buildVcard(card);
  sendVcard(res, vcard);
});

// ALTCHA: Challenge für das Widget
app.get('/api/altcha-challenge', async (req, res) => {
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    console.warn('[ALTCHA] challenge rejected: disabled/misconfigured');
    return res.status(400).json({ error: 'ALTCHA nicht aktiv' });
  }
  try {
    const challenge = await createChallenge({
      hmacKey: card.altchaSecret,
      algorithm: 'SHA-256',
      maxNumber: 200000
    });
    console.log('[ALTCHA] challenge issued');
    if (ALTCHA_DEBUG) {
      console.log(
        '[ALTCHA] challenge(v1) created algorithm=' + challenge.algorithm +
        ' maxnumber=' + challenge.maxnumber +
        ' hasSignature=' + !!challenge.signature
      );
    }
    res.json(challenge);
  } catch (err) {
    console.error('ALTCHA challenge error:', err);
    return res.status(500).json({ error: 'Challenge konnte nicht erstellt werden' });
  }
});

// ALTCHA-Gate bestanden -> Cookie setzen.
app.post('/api/altcha-gate', express.urlencoded({ extended: false }), async (req, res) => {
  const wantsJson = ((req.get('accept') || '').toLowerCase().indexOf('application/json') !== -1);
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    console.warn('[ALTCHA] gate rejected: disabled/misconfigured');
    return wantsJson
      ? res.status(400).json({ error: 'ALTCHA nicht aktiv' })
      : res.status(400).send('ALTCHA nicht aktiv');
  }
  const payload = (req.body && req.body.altcha) || '';
  if (ALTCHA_DEBUG) {
    console.log(
      '[ALTCHA] gate request payloadLength=' + String(payload || '').length +
      ' contentType=' + (req.get('content-type') || '-') +
      ' acceptsJson=' + wantsJson
    );
  }
  if (!payload) {
    console.warn('[ALTCHA] gate rejected: missing payload');
    return wantsJson
      ? res.status(400).json({ error: 'ALTCHA Payload fehlt' })
      : res.status(400).send('ALTCHA Payload fehlt');
  }
  if (isAltchaPayloadReused(payload)) {
    console.warn('[ALTCHA] gate rejected: replay detected');
    return wantsJson
      ? res.status(409).json({ error: 'Challenge bereits verwendet' })
      : res.status(409).send('Challenge bereits verwendet');
  }
  const ok = await verifyAltchaPayload(payload, card.altchaSecret);
  if (!ok) {
    console.warn('[ALTCHA] gate rejected: verification failed');
    return wantsJson
      ? res.status(403).json({ error: 'Verifizierung fehlgeschlagen' })
      : res.status(403).send('Verifizierung fehlgeschlagen');
  }
  rememberUsedAltchaPayload(payload);
  console.log('[ALTCHA] gate accepted');
  if (ALTCHA_DEBUG) console.log('[ALTCHA] gate accepted, setting gate cookie');
  const cookieVal = signGateCookie(card.altchaSecret, GATE_COOKIE_MAX_AGE_MS);
  res.cookie(GATE_COOKIE_NAME, cookieVal, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: GATE_COOKIE_MAX_AGE_MS,
    secure: process.env.NODE_ENV === 'production'
  });
  if (wantsJson) return res.json({ redirect: '/' });
  return res.redirect(302, '/');
});

app.post('/api/vcard', express.json(), async (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  if (!card.altchaProtected || !card.altchaSecret) {
    const vcard = await buildVcard(card);
    return sendVcard(res, vcard);
  }
  if (!hasValidGateCookie(req, card.altchaSecret)) {
    return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
  }
  const vcard = await buildVcard(card);
  sendVcard(res, vcard);
});

// Admin login
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password === ADMIN_PASSWORD) {
    req.session.admin = true;
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Falsches Passwort' });
});

app.post('/api/admin/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// Admin: get full card
app.get('/api/admin/card', requireAdmin, (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  const publicUrl = (process.env.PUBLIC_URL || '').trim();
  res.json({ ...card, publicUrl: publicUrl || undefined });
});

// Admin: update card
app.put('/api/admin/card', requireAdmin, (req, res) => {
  const card = loadCard();
  const privateEmail = (req.body && typeof req.body.privateEmail === 'string')
    ? req.body.privateEmail.trim()
    : '';
  const altchaSecret = (req.body && typeof req.body.altchaSecret === 'string')
    ? req.body.altchaSecret.trim()
    : '';
  const altchaProtected = !!(req.body && req.body.altchaProtected);
  if (privateEmail && !isValidEmail(privateEmail)) {
    return res.status(400).json({ error: 'Ungültige private E-Mail-Adresse' });
  }
  if (altchaProtected && !altchaSecret) {
    return res.status(400).json({ error: 'ALTCHA Secret Key fehlt' });
  }
  const next = { ...card, ...req.body };
  next.privateEmail = privateEmail;
  next.altchaProtected = altchaProtected;
  next.altchaSecret = altchaSecret;
  delete next.vcardTurnstileProtected;
  delete next.turnstileSiteKey;
  delete next.turnstileSecretKey;
  saveCard(next);
  res.json(next);
});

// Admin: upload images
app.post('/api/admin/upload', requireAdmin, upload.fields([
  { name: 'headerImage', maxCount: 1 },
  { name: 'profileImage', maxCount: 1 },
  { name: 'companyLogo', maxCount: 1 }
]), (req, res) => {
  const card = loadCard() || {};
  if (req.files.headerImage) card.headerImage = req.files.headerImage[0].filename;
  if (req.files.profileImage) card.profileImage = req.files.profileImage[0].filename;
  if (req.files.companyLogo) card.companyLogo = req.files.companyLogo[0].filename;
  saveCard(card);
  res.json({ headerImage: card.headerImage, profileImage: card.profileImage, companyLogo: card.companyLogo });
});

// QR-Code als PNG (Profil-URL + optional Profilbild in der Mitte)
function sendQrPng(profileUrl, res) {
  const card = loadCard();
  const size = 400;
  const logoSize = Math.round(size * 0.22);

  QRCode.toDataURL(profileUrl, {
    width: size,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: { dark: '#000000', light: '#ffffff' }
  })
    .then((dataUrl) => {
      const qrBuf = Buffer.from(dataUrl.replace(/^data:image\/\w+;base64,/, ''), 'base64');
      if (!card || !card.profileImage) {
        res.setHeader('Content-Type', 'image/png');
        return res.send(qrBuf);
      }
      const logoPath = path.join(UPLOADS_PATH, card.profileImage);
      if (!fs.existsSync(logoPath)) {
        res.setHeader('Content-Type', 'image/png');
        return res.send(qrBuf);
      }
      return sharp(logoPath)
        .resize(logoSize, logoSize)
        .toBuffer()
        .then((logoBuf) => {
          const inset = Math.round((size - logoSize) / 2);
          return sharp(qrBuf)
            .composite([{ input: logoBuf, top: inset, left: inset }])
            .png()
            .toBuffer();
        })
        .then((png) => {
          res.setHeader('Content-Type', 'image/png');
          res.send(png);
        });
    })
    .catch((err) => {
      console.error(err);
      res.status(500).send('QR-Code konnte nicht erzeugt werden');
    });
}

// Öffentlich: QR-Code zum Teilen (url = Profil-URL für den QR)
app.get('/api/qrcode', (req, res) => {
  const profileUrl = (req.query.url || '').trim() || (process.env.PUBLIC_URL || '').trim() || (req.protocol + '://' + (req.get('host') || ''));
  if (!profileUrl) return res.status(400).send('Parameter url fehlt');
  sendQrPng(profileUrl, res);
});

// Admin: QR-Code zur Profil-URL mit Profilbild in der Mitte
app.get('/api/admin/qrcode', requireAdmin, (req, res) => {
  const profileUrl = (req.query.url || '').trim();
  if (!profileUrl) return res.status(400).send('Parameter url fehlt');
  sendQrPng(profileUrl, res);
});

// Static: optimiertes Profilbild (Avatar) – auf 400x400 skaliert
app.get('/uploads/profileImage.:ext', async (req, res) => {
  const ext = (req.params.ext || '').toLowerCase();
  const filename = 'profileImage.' + ext;
  const filePath = path.join(UPLOADS_PATH, filename);
  if (!fs.existsSync(filePath)) return res.status(404).end();
  try {
    let img = sharp(filePath).resize(400, 400, { fit: 'cover', position: 'centre' });
    if (ext === '.png' || ext === 'png') {
      img = img.png({ compressionLevel: 9 });
      res.setHeader('Content-Type', 'image/png');
    } else {
      img = img.jpeg({ quality: 82 });
      res.setHeader('Content-Type', 'image/jpeg');
    }
    const buf = await img.toBuffer();
    res.send(buf);
  } catch (err) {
    console.error('profile avatar resize error:', err);
    res.sendFile(filePath);
  }
});

// Static: uploads
app.use('/uploads', express.static(UPLOADS_PATH));

// Favicon: profile image or default
app.get('/favicon.ico', (req, res) => {
  const card = loadCard();
  if (card && card.profileImage) {
    const p = path.join(UPLOADS_PATH, card.profileImage);
    if (fs.existsSync(p)) {
      const ext = path.extname(p).toLowerCase();
      res.setHeader('Content-Type', ext === '.png' ? 'image/png' : 'image/jpeg');
      return res.sendFile(p);
    }
  }
  res.status(204).end();
});

// Index-Seite mit dynamischen Meta-Tags (Suchmaschinen)
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');
const GATE_PATH = path.join(PUBLIC_DIR, 'gate.html');

function serveGatePage(req, res) {
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    console.warn('[BAD] Visitenkarte-Abruf fehlgeschlagen: Gate nicht konfiguriert' + reqLogMeta(req));
    return res.status(500).send('Gate nicht konfiguriert');
  }
  let html;
  try {
    html = fs.readFileSync(GATE_PATH, 'utf8');
  } catch (e) {
    console.warn('[BAD] Visitenkarte-Abruf fehlgeschlagen: Gate-Seite nicht gefunden' + reqLogMeta(req));
    return res.status(500).send('Gate-Seite nicht gefunden');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
}

function serveIndexPage(req, res) {
  const card = loadCard();
  if (card && card.altchaProtected && card.altchaSecret) {
    if (!hasValidGateCookie(req, card.altchaSecret)) {
      console.warn('[BAD] Visitenkarte-Abruf blockiert: ALTCHA-Gate erforderlich' + reqLogMeta(req));
      return serveGatePage(req, res);
    }
  }
  let html;
  try {
    html = fs.readFileSync(INDEX_PATH, 'utf8');
  } catch (e) {
    console.warn('[BAD] Visitenkarte-Abruf fehlgeschlagen: Karten-Seite nicht gefunden' + reqLogMeta(req));
    return res.status(500).send('Seite nicht gefunden');
  }
  const allowIndexing = !!(card && card.allowIndexing);
  const publicUrl = (process.env.PUBLIC_URL || '').trim().replace(/\/$/, '') || req.protocol + '://' + (req.get('host') || '');
  const baseUrl = publicUrl.replace(/\/$/, '');


  if (allowIndexing) {
    res.setHeader('X-Robots-Tag', 'index, follow');
    const title = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Visitenkarte';
    const description = (card.claim || '') + (card.company ? ' – ' + card.company : '') || title + ' – Digitale Visitenkarte';
    const imageUrl = card.profileImage ? baseUrl + '/uploads/' + encodeURIComponent(card.profileImage) : (card.headerImage ? baseUrl + '/uploads/' + encodeURIComponent(card.headerImage) : '');
    const meta = [
      '<meta name="robots" content="index, follow">',
      '<meta name="description" content="' + escapeHtml(description) + '">',
      '<link rel="canonical" href="' + escapeHtml(baseUrl + '/') + '">',
      '<meta property="og:type" content="profile">',
      '<meta property="og:title" content="' + escapeHtml(title) + '">',
      '<meta property="og:description" content="' + escapeHtml(description) + '">',
      '<meta property="og:url" content="' + escapeHtml(baseUrl + '/') + '">',
      '<meta property="og:locale" content="de_DE">'
    ].join('\n  ');
    if (imageUrl) meta += '\n  <meta property="og:image" content="' + escapeHtml(imageUrl) + '">';
    html = html.replace('</head>', '\n  ' + meta + '\n</head>');
  } else {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const meta = '<meta name="robots" content="noindex, nofollow">';
    html = html.replace('</head>', '\n  ' + meta + '\n</head>');
  }
  let payload = card ? { ...card, publicUrl: (publicUrl || '').trim() || undefined } : null;
  if (payload && isCrawler(req) && payload.socials) {
    payload = { ...payload, socials: payload.socials.map(function (s) { return { service: s.service, url: '' }; }) };
  }
  if (payload) {
    var clientCard = Object.assign({}, payload);
    delete clientCard.turnstileSecretKey;
    delete clientCard.altchaSecret;
    clientCard.altchaProtected = !!clientCard.altchaProtected;
    var cardJson = JSON.stringify(clientCard).replace(/<\/script/gi, '\\u003c/script');
    html = html.replace('<body>', '<body>\n<script>window.__CARD__=' + cardJson + ';</script>');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  console.log('[GOOD] Visitenkarte vollständig ausgeliefert' + reqLogMeta(req));
  res.send(html);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

app.get('/', serveIndexPage);
app.get('/index.html', serveIndexPage);

app.get('/share', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'share.html'));
});

app.get('/robots.txt', (req, res) => {
  const card = loadCard();
  const allowIndexing = !!(card && card.allowIndexing);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (allowIndexing) {
    res.send('User-agent: *\nAllow: /\n');
  } else {
    res.send('User-agent: *\nDisallow: /\n');
  }
});

app.use(express.static(PUBLIC_DIR));
app.use((req, res) => {
  res.sendFile(INDEX_PATH);
});

app.listen(PORT, () => console.log('Server listening on port', PORT));
