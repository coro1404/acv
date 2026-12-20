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
const { createChallenge, verifySolution, randomInt } = require('altcha-lib');
const { deriveKey: pbkdf2DeriveKey } = require('altcha-lib/algorithms/pbkdf2');

const PORT = parseInt(process.env.PORT || '7766', 10) || 7766;
const IS_PROD = process.env.NODE_ENV === 'production';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/$/, '');
const DATA_DIR = path.join(__dirname, 'data');
const DATA_PATH = path.join(DATA_DIR, 'card.json');
const TOKENS_PATH = path.join(DATA_DIR, 'tokens.json');
const STATS_PATH = path.join(DATA_DIR, 'stats.json');
const PGP_PATH = path.join(DATA_DIR, 'pgp-key.asc');
const UPLOADS_PATH = path.join(__dirname, 'uploads');
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');
const GATE_PATH = path.join(PUBLIC_DIR, 'gate.html');
const SHARE_PATH = path.join(PUBLIC_DIR, 'share.html');

const GATE_COOKIE_NAME = 'acv_gate';
const PASS_COOKIE_NAME = 'acv_pass';
const GATE_COOKIE_MAX_AGE_MS = 30 * 60 * 1000; // 30 Minuten
const PASS_COOKIE_DEFAULT_MS = 60 * 60 * 1000; // 60 Minuten
const ALTCHA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 Minuten
const ALTCHA_REPLAY_TTL_MS = 10 * 60 * 1000; // 10 Minuten (> Challenge-TTL)
const ALTCHA_REPLAY_CACHE_MAX = 10000;
const ALTCHA_PBKDF2_COST = 5000;
const ALTCHA_DEBUG = process.env.ALTCHA_DEBUG === '1';
const QR_CACHE_MAX = 50;
const OG_CACHE_MAX = 10;

const ALLOWED_IMAGE_FIELDS = ['headerImage', 'profileImage', 'companyLogo'];
const UPLOAD_FILENAME_RE = /^(headerImage|profileImage|companyLogo)\.(jpg|png)$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_POSITIONS = new Set(['left', 'center', 'right']);
const ALLOWED_SHAPES = new Set(['round', 'square']);
const ALLOWED_LANGS = new Set(['de', 'en']);
const ALLOWED_ALTCHA_MODES = new Set(['actions', 'gate']);
const ALLOWED_VCARD_VERSIONS = new Set(['3.0', '4.0']);
const ALLOWED_REVEAL_FIELDS = new Set(['email', 'phone', 'workPhone', 'fax']);
const ALLOWED_SOCIALS = new Set([
  'linkedin', 'mastodon', 'signal', 'x', 'github',
  'instagram', 'facebook', 'telegram', 'whatsapp', 'xing',
  'bluesky', 'matrix', 'threema', 'cal', 'pgp', 'website'
]);

const IMAGE_MAX_DIMENSIONS = {
  headerImage: { width: 1920, height: 1080 },
  profileImage: { width: 1024, height: 1024 },
  companyLogo: { width: 1024, height: 1024 }
};

// ---------------------------------------------------------------------------
// Admin Authentication (supports ADMIN_PASSWORD_HASH=scrypt$<salt>$<hash> or ADMIN_PASSWORD)
// ---------------------------------------------------------------------------
const RAW_ADMIN_HASH = (process.env.ADMIN_PASSWORD_HASH || '').trim();
let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
let ADMIN_SCRYPT = null;
let ADMIN_PASSWORD_SHA256 = null;

if (RAW_ADMIN_HASH) {
  const parts = RAW_ADMIN_HASH.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) {
    console.error('[FATAL] ADMIN_PASSWORD_HASH must be in format: scrypt$<saltHex>$<hashHex>');
    process.exit(1);
  }
  ADMIN_SCRYPT = {
    salt: Buffer.from(parts[1], 'hex'),
    hash: Buffer.from(parts[2], 'hex')
  };
  if (ADMIN_SCRYPT.salt.length < 8 || ADMIN_SCRYPT.hash.length < 16) {
    console.error('[FATAL] ADMIN_PASSWORD_HASH salt or hash is too short.');
    process.exit(1);
  }
} else {
  if (!ADMIN_PASSWORD) {
    if (IS_PROD) {
      console.error('[FATAL] ADMIN_PASSWORD or ADMIN_PASSWORD_HASH must be set in production.');
      process.exit(1);
    }
    ADMIN_PASSWORD = crypto.randomBytes(16).toString('base64url');
    console.warn('[WARN] ADMIN_PASSWORD not set. Generated temporary dev password: ' + ADMIN_PASSWORD);
  }
  ADMIN_PASSWORD_SHA256 = crypto.createHash('sha256').update(ADMIN_PASSWORD, 'utf8').digest();
}

function verifyAdminPassword(password) {
  if (typeof password !== 'string') return false;
  if (ADMIN_SCRYPT) {
    try {
      const derived = crypto.scryptSync(password, ADMIN_SCRYPT.salt, ADMIN_SCRYPT.hash.length);
      return derived.length === ADMIN_SCRYPT.hash.length && crypto.timingSafeEqual(derived, ADMIN_SCRYPT.hash);
    } catch (e) {
      return false;
    }
  }
  const inputHash = crypto.createHash('sha256').update(password, 'utf8').digest();
  return crypto.timingSafeEqual(inputHash, ADMIN_PASSWORD_SHA256);
}

// Optional RFC 6238 TOTP 2FA (Base32 secret via ADMIN_TOTP_SECRET)
const ADMIN_TOTP_SECRET = (process.env.ADMIN_TOTP_SECRET || '').replace(/[\s=-]+/g, '').toUpperCase();

function decodeBase32(str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of str) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error('Invalid Base32 character');
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

let ADMIN_TOTP_KEY = null;
if (ADMIN_TOTP_SECRET) {
  try {
    ADMIN_TOTP_KEY = decodeBase32(ADMIN_TOTP_SECRET);
    if (ADMIN_TOTP_KEY.length < 10) throw new Error('Secret too short');
  } catch (e) {
    console.error('[FATAL] Invalid ADMIN_TOTP_SECRET (expected valid Base32, >= 16 chars).');
    process.exit(1);
  }
}

function generateTotp(keyBuf, counterStep) {
  const buf = Buffer.alloc(8);
  let counter = counterStep;
  for (let i = 7; i >= 0; i -= 1) {
    buf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac('sha1', keyBuf).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function verifyTotp(codeInput) {
  if (!ADMIN_TOTP_KEY) return true;
  const code = String(codeInput || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  const currentStep = Math.floor(Date.now() / 30000);
  const codeBuf = Buffer.from(code, 'utf8');
  for (const delta of [-1, 0, 1]) {
    const expected = Buffer.from(generateTotp(ADMIN_TOTP_KEY, currentStep + delta), 'utf8');
    if (crypto.timingSafeEqual(codeBuf, expected)) return true;
  }
  return false;
}

// SESSION_SECRET: never derive from ADMIN_PASSWORD
let SESSION_SECRET = (process.env.SESSION_SECRET || '').trim();
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[WARN] SESSION_SECRET not set. Generated ephemeral secret (admin sessions reset on restart).');
}

// Separate signing secret for pass cookies (does not leak or depend on altchaSecret changes)
const PASS_COOKIE_SECRET = crypto.createHmac('sha256', SESSION_SECRET).update('acv-pass-cookie-v1').digest('hex');

const COOKIE_SECURE_ENV = (process.env.COOKIE_SECURE || '').trim().toLowerCase();
const PUBLIC_URL_IS_HTTPS = /^https:\/\//i.test(PUBLIC_URL);

function shouldUseSecureCookie(req) {
  if (COOKIE_SECURE_ENV === 'true' || COOKIE_SECURE_ENV === '1') return true;
  if (COOKIE_SECURE_ENV === 'false' || COOKIE_SECURE_ENV === '0') return false;
  return PUBLIC_URL_IS_HTTPS || !!(req && req.secure);
}

// ---------------------------------------------------------------------------
// Express Setup & Security Middleware
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');

const trustProxyRaw = (process.env.TRUST_PROXY || (IS_PROD ? '1' : '0')).trim().toLowerCase();
if (trustProxyRaw === 'false' || trustProxyRaw === '0') {
  app.set('trust proxy', false);
} else if (/^\d+$/.test(trustProxyRaw)) {
  app.set('trust proxy', parseInt(trustProxyRaw, 10));
} else if (trustProxyRaw === 'true') {
  app.set('trust proxy', 1);
}

function sanitizeLogValue(value, maxLen) {
  const limit = maxLen || 180;
  return String(value == null ? '-' : value)
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .slice(0, limit);
}

function reqLogMeta(req) {
  const ip = sanitizeLogValue(req.ip || '-', 64);
  const ua = sanitizeLogValue(req.get('user-agent') || '-', 180);
  return ' ip=' + ip + ' ua="' + ua + '"';
}

function createRateLimiter({ windowMs, max, maxEntries = 5000 }) {
  const buckets = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }, Math.max(windowMs, 60 * 1000));
  if (timer.unref) timer.unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      if (buckets.size >= maxEntries) {
        const firstKey = buckets.keys().next().value;
        if (firstKey !== undefined) buckets.delete(firstKey);
      }
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(retryAfter, 1)));
      return res.status(429).json({ error: 'Zu viele Anfragen. Bitte später erneut versuchen.' });
    }
    return next();
  };
}

const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const altchaChallengeLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });
const altchaGateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });
const altchaLogLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });
const revealLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });
const qrcodeLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 60 });
const vcardLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });

app.use((req, res, next) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'nonce-" + nonce + "'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self'",
      "worker-src 'self' blob:",
      "manifest-src 'self'",
      "frame-src 'self'",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ')
  );
  if (shouldUseSecureCookie(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

app.use(compression());
app.use(cookieParser());

app.get('/healthz', (req, res) => {
  res.json({ ok: true });
});

app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - startedAt;
    const status = res.statusCode;
    const level = status >= 500 ? 'ERROR' : (status >= 400 ? 'WARN' : 'INFO');
    console.log(
      '[' + level + '] ' +
      sanitizeLogValue(req.method, 16) + ' ' + sanitizeLogValue(req.originalUrl, 240) +
      ' -> ' + status + ' ' + ms + 'ms' +
      reqLogMeta(req)
    );
  });
  next();
});

app.post('/api/altcha-client-log', altchaLogLimiter, express.json({ limit: '16kb' }), (req, res) => {
  if (!ALTCHA_DEBUG) return res.status(204).end();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const event = sanitizeLogValue(body.event || 'unknown', 64);
  const detail = body.detail && typeof body.detail === 'object' ? body.detail : {};
  const safe = {
    state: detail.state != null ? sanitizeLogValue(detail.state, 32) : null,
    message: detail.message != null ? sanitizeLogValue(detail.message, 120) : null
  };
  console.log('[ALTCHA-CLIENT] event=' + event + ' detail=' + JSON.stringify(safe));
  return res.status(204).end();
});

app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));

app.use(cookieSession({
  name: 'acv.sid',
  secret: SESSION_SECRET,
  maxAge: 24 * 60 * 60 * 1000,
  httpOnly: true,
  sameSite: 'lax',
  secure: false
}));
app.use((req, res, next) => {
  if (req.sessionOptions) {
    req.sessionOptions.secure = shouldUseSecureCookie(req);
  }
  next();
});

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_PATH)) fs.mkdirSync(UPLOADS_PATH, { recursive: true });

// ---------------------------------------------------------------------------
// Storage Helpers (atomic writes + in-memory caches)
// ---------------------------------------------------------------------------
const usedAltchaPayloads = new Map();
const avatarCache = new Map();
const qrCache = new Map();
const ogCache = new Map();
let cardCache = { data: null, mtimeMs: -1 };
let tokensCache = { data: null, mtimeMs: -1 };
let statsCache = null;
let statsDirty = false;
let statsFlushTimer = null;

function atomicWriteFileSync(targetPath, content) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, '.' + path.basename(targetPath) + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp');
  const fd = fs.openSync(tmpPath, 'w', 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

const DEFAULT_CARD = {
  headerImage: '',
  profileImage: '',
  companyLogo: '',
  profileImagePosition: 'center',
  profileImageShape: 'round',
  allowIndexing: false,
  defaultLang: 'de',
  claim: 'Ihre digitale Visitenkarte',
  claimEn: '',
  firstName: 'Max',
  lastName: 'Mustermann',
  company: 'Muster GmbH',
  companyPostal: '',
  jobTitle: 'Geschäftsführer',
  jobTitleEn: '',
  email: 'max@example.com',
  privateEmail: '',
  phone: '+49 171 12345678',
  workPhone: '',
  fax: '',
  note: '',
  vcardVersion: '3.0',
  website: 'https://example.com',
  street: 'Musterstraße 1',
  city: 'Berlin',
  zip: '10115',
  country: 'Deutschland',
  location: '',
  birthday: '',
  colorScheme: { primary: '#1a1a2e', secondary: '#16213e', accent: '#0f3460', text: '#eaeaea', textMuted: '#a0a0a0' },
  socials: [
    { service: 'linkedin', url: '' },
    { service: 'mastodon', url: '' },
    { service: 'bluesky', url: '' },
    { service: 'signal', url: '' },
    { service: 'x', url: '' },
    { service: 'github', url: '' },
    { service: 'website', url: '' }
  ],
  altchaProtected: false,
  altchaMode: 'actions',
  altchaSecret: ''
};

function sanitizeImageFilename(filename) {
  if (typeof filename !== 'string') return '';
  const trimmed = filename.trim();
  return UPLOAD_FILENAME_RE.test(trimmed) ? trimmed : '';
}

function safeUploadPath(filename) {
  const safe = sanitizeImageFilename(filename);
  if (!safe) return null;
  const resolved = path.resolve(UPLOADS_PATH, safe);
  if (!resolved.startsWith(UPLOADS_PATH + path.sep)) return null;
  return resolved;
}

function getFileMtime(filePath) {
  try {
    return Math.floor(fs.statSync(filePath).mtimeMs);
  } catch (e) {
    return 0;
  }
}

function getImageVersions(card) {
  const versions = {};
  for (const field of ALLOWED_IMAGE_FIELDS) {
    const safe = sanitizeImageFilename(card && card[field]);
    if (safe) {
      const p = safeUploadPath(safe);
      const mtime = p ? getFileMtime(p) : 0;
      if (mtime > 0) versions[field] = mtime;
    }
  }
  return versions;
}

function hasPgpKey() {
  return fs.existsSync(PGP_PATH);
}

function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const card = { ...DEFAULT_CARD, ...raw };
  card.headerImage = sanitizeImageFilename(raw.headerImage);
  card.profileImage = sanitizeImageFilename(raw.profileImage);
  card.companyLogo = sanitizeImageFilename(raw.companyLogo);
  card.altchaProtected = !!raw.altchaProtected;
  card.altchaMode = ALLOWED_ALTCHA_MODES.has(raw.altchaMode) ? raw.altchaMode : 'actions';
  card.altchaSecret = typeof raw.altchaSecret === 'string' ? raw.altchaSecret : '';
  card.allowIndexing = !!raw.allowIndexing;
  card.defaultLang = ALLOWED_LANGS.has(raw.defaultLang) ? raw.defaultLang : 'de';
  card.vcardVersion = ALLOWED_VCARD_VERSIONS.has(raw.vcardVersion) ? raw.vcardVersion : '3.0';
  card.profileImagePosition = ALLOWED_POSITIONS.has(raw.profileImagePosition) ? raw.profileImagePosition : 'center';
  card.profileImageShape = ALLOWED_SHAPES.has(raw.profileImageShape) ? raw.profileImageShape : 'round';
  delete card.vcardTurnstileProtected;
  delete card.turnstileSiteKey;
  delete card.turnstileSecretKey;
  return card;
}

function loadCard() {
  try {
    const stat = fs.statSync(DATA_PATH);
    if (cardCache.data && cardCache.mtimeMs === stat.mtimeMs) {
      return cardCache.data;
    }
    const raw = fs.readFileSync(DATA_PATH, 'utf8');
    const parsed = normalizeCard(JSON.parse(raw));
    cardCache = { data: parsed, mtimeMs: stat.mtimeMs };
    return parsed;
  } catch (e) {
    return null;
  }
}

function saveCard(data) {
  const normalized = normalizeCard(data) || DEFAULT_CARD;
  atomicWriteFileSync(DATA_PATH, JSON.stringify(normalized, null, 2));
  ogCache.clear();
  try {
    const stat = fs.statSync(DATA_PATH);
    cardCache = { data: normalized, mtimeMs: stat.mtimeMs };
  } catch (e) {
    cardCache = { data: normalized, mtimeMs: -1 };
  }
  return normalized;
}

function loadTokens() {
  try {
    const stat = fs.statSync(TOKENS_PATH);
    if (tokensCache.data && tokensCache.mtimeMs === stat.mtimeMs) {
      return tokensCache.data;
    }
    const parsed = JSON.parse(fs.readFileSync(TOKENS_PATH, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : [];
    tokensCache = { data: list, mtimeMs: stat.mtimeMs };
    return list;
  } catch (e) {
    return [];
  }
}

function saveTokens(list) {
  const clean = Array.isArray(list) ? list : [];
  atomicWriteFileSync(TOKENS_PATH, JSON.stringify(clean, null, 2));
  try {
    const stat = fs.statSync(TOKENS_PATH);
    tokensCache = { data: clean, mtimeMs: stat.mtimeMs };
  } catch (e) {
    tokensCache = { data: clean, mtimeMs: -1 };
  }
  return clean;
}

function loadStats() {
  if (statsCache) return statsCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(STATS_PATH, 'utf8'));
    statsCache = {
      cardViews: Number(parsed.cardViews) || 0,
      vcardDownloads: Number(parsed.vcardDownloads) || 0,
      qrViews: Number(parsed.qrViews) || 0,
      updatedAt: parsed.updatedAt || new Date().toISOString()
    };
  } catch (e) {
    statsCache = { cardViews: 0, vcardDownloads: 0, qrViews: 0, updatedAt: new Date().toISOString() };
  }
  return statsCache;
}

function flushStats() {
  if (!statsDirty || !statsCache) return;
  try {
    statsCache.updatedAt = new Date().toISOString();
    atomicWriteFileSync(STATS_PATH, JSON.stringify(statsCache, null, 2));
    statsDirty = false;
  } catch (e) {
    console.error('[ERROR] Failed to flush stats:', e);
  }
}

function incrementStat(key) {
  const stats = loadStats();
  if (typeof stats[key] !== 'number') return;
  stats[key] += 1;
  statsDirty = true;
  if (!statsFlushTimer) {
    statsFlushTimer = setTimeout(() => {
      statsFlushTimer = null;
      flushStats();
    }, 5000);
    if (statsFlushTimer.unref) statsFlushTimer.unref();
  }
}

if (!loadCard()) {
  saveCard(DEFAULT_CARD);
}

// ---------------------------------------------------------------------------
// Signed Cookies (ALTCHA gate + share-token pass)
// ---------------------------------------------------------------------------
function signCookieValue(secret, payload) {
  const str = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', secret).update(str).digest('hex');
  return Buffer.from(str, 'utf8').toString('base64url') + '.' + sig;
}

function verifyCookieValue(secret, cookie, expectedType) {
  if (!cookie || typeof cookie !== 'string' || !secret) return false;
  const parts = cookie.split('.');
  if (parts.length !== 2) return false;
  try {
    const sigBuf = Buffer.from(parts[1], 'hex');
    const str = Buffer.from(parts[0], 'base64url').toString('utf8');
    const payload = JSON.parse(str);
    if (payload.v !== 2 || payload.t !== expectedType) return false;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return false;
    const expected = crypto.createHmac('sha256', secret).update(str).digest();
    if (sigBuf.length !== expected.length) return false;
    return crypto.timingSafeEqual(sigBuf, expected);
  } catch (e) {
    return false;
  }
}

function hasValidGateCookie(req, secret) {
  const cookie = req.cookies && req.cookies[GATE_COOKIE_NAME];
  return verifyCookieValue(secret, cookie, 'gate');
}

function hasValidPassCookie(req) {
  const cookie = req.cookies && req.cookies[PASS_COOKIE_NAME];
  return verifyCookieValue(PASS_COOKIE_SECRET, cookie, 'pass');
}

function hasCaptchaBypass(req, card) {
  if (!card || !card.altchaProtected || !card.altchaSecret) return true;
  return hasValidGateCookie(req, card.altchaSecret) || hasValidPassCookie(req);
}

function isFullPageGateBlocking(req, card) {
  return !!(
    card &&
    card.altchaProtected &&
    card.altchaMode === 'gate' &&
    card.altchaSecret &&
    !hasCaptchaBypass(req, card)
  );
}

function isActionCaptchaBlocking(req, card) {
  return !!(
    card &&
    card.altchaProtected &&
    card.altchaSecret &&
    !hasCaptchaBypass(req, card)
  );
}

function setGateCookie(res, req, secret) {
  const val = signCookieValue(secret, { v: 2, t: 'gate', exp: Date.now() + GATE_COOKIE_MAX_AGE_MS });
  res.cookie(GATE_COOKIE_NAME, val, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: GATE_COOKIE_MAX_AGE_MS,
    secure: shouldUseSecureCookie(req)
  });
}

// ---------------------------------------------------------------------------
// ALTCHA v2 (PBKDF2/SHA-256) + Replay Cache
// ---------------------------------------------------------------------------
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
  return crypto.createHash('sha256').update(String(payload || '')).digest('hex');
}

function isAltchaPayloadReused(payload) {
  const now = Date.now();
  pruneUsedAltchaPayloads(now);
  const expiresAt = usedAltchaPayloads.get(altchaPayloadHash(payload));
  return !!(expiresAt && expiresAt > now);
}

function rememberUsedAltchaPayload(payload) {
  const now = Date.now();
  usedAltchaPayloads.set(altchaPayloadHash(payload), now + ALTCHA_REPLAY_TTL_MS);
  pruneUsedAltchaPayloads(now);
}

async function createAltchaV2Challenge(secret) {
  return createChallenge({
    algorithm: 'PBKDF2/SHA-256',
    cost: ALTCHA_PBKDF2_COST,
    counter: randomInt(10, 50),
    deriveKey: pbkdf2DeriveKey,
    hmacSignatureSecret: secret,
    hmacKeySignatureSecret: secret,
    expiresAt: new Date(Date.now() + ALTCHA_CHALLENGE_TTL_MS)
  });
}

async function verifyAltchaV2Payload(rawPayload, secret) {
  if (!rawPayload || typeof rawPayload !== 'string' || !secret) return { ok: false, reason: 'missing' };
  if (isAltchaPayloadReused(rawPayload)) return { ok: false, reason: 'reused' };
  try {
    const decoded = JSON.parse(Buffer.from(rawPayload, 'base64').toString('utf8'));
    if (!decoded || typeof decoded !== 'object' || !decoded.challenge || !decoded.solution) {
      return { ok: false, reason: 'invalid' };
    }
    const result = await verifySolution({
      challenge: decoded.challenge,
      solution: decoded.solution,
      deriveKey: pbkdf2DeriveKey,
      hmacSignatureSecret: secret,
      hmacKeySignatureSecret: secret
    });
    if (ALTCHA_DEBUG) {
      console.log('[ALTCHA-V2] verify result=' + JSON.stringify(result));
    }
    if (!result || !result.verified) {
      return { ok: false, reason: result && result.expired ? 'expired' : 'invalid' };
    }
    rememberUsedAltchaPayload(rawPayload);
    return { ok: true };
  } catch (err) {
    console.error('ALTCHA v2 verify error:', err);
    return { ok: false, reason: 'invalid' };
  }
}

// ---------------------------------------------------------------------------
// Validation & Formatting Helpers
// ---------------------------------------------------------------------------
function isValidEmail(value) {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function isSafeHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen || 300);
}

function getBaseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  return req.protocol + '://' + (req.get('host') || 'localhost:' + PORT);
}

function safeRedirectPath(raw) {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || /[\r\n]/.test(trimmed)) {
    return '/';
  }
  return trimmed;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugifyFilename(name) {
  const slug = String(name || 'contact')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'contact';
}

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ error: 'Nicht autorisiert' });
}

// Same-origin CSRF defense-in-depth for state-changing admin endpoints
function requireSameOrigin(req, res, next) {
  const origin = req.get('origin');
  const referer = req.get('referer');
  const allowedHosts = new Set();
  const reqHost = req.get('host');
  if (reqHost) allowedHosts.add(reqHost.toLowerCase());
  if (PUBLIC_URL) {
    try { allowedHosts.add(new URL(PUBLIC_URL).host.toLowerCase()); } catch (e) { /* ignore */ }
  }
  const source = origin || referer;
  if (!source) return next(); // Non-browser clients / same-origin fetch without Origin
  try {
    const srcHost = new URL(source).host.toLowerCase();
    if (!allowedHosts.has(srcHost)) {
      return res.status(403).json({ error: 'CSRF-Prüfung fehlgeschlagen (Origin nicht erlaubt).' });
    }
    return next();
  } catch (e) {
    return res.status(403).json({ error: 'Ungültiger Origin-Header.' });
  }
}

function isCrawler(req) {
  const ua = (req.get('User-Agent') || '').toLowerCase();
  return /googlebot|bingbot|slurp|duckduckbot|yandex|baiduspider|facebookexternalhit|twitterbot|rogerbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest|slackbot|vkshare|w3c_validator|whatsapp|sogou|applebot|petalbot/i.test(ua);
}

function isSensitiveSocial(social) {
  if (!social || typeof social !== 'object') return false;
  if (social.service === 'whatsapp') return true;
  if (typeof social.url === 'string' && /(^|\/\/)(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\//i.test(social.url.trim())) {
    return true;
  }
  return false;
}

// Public card payload: NO plaintext emails, phones, fax, WhatsApp URLs, or secrets!
function toPublicCardPayload(card, req) {
  const crawler = isCrawler(req);
  const publicSocials = (card.socials || []).map((s) => {
    if (!s || typeof s !== 'object') return null;
    if (crawler) return { service: s.service, url: '' };
    if (s.url && s.url.trim() && isSensitiveSocial(s)) {
      return { service: s.service, url: '', protected: true };
    }
    return { service: s.service, url: s.url || '' };
  }).filter(Boolean);

  const payload = {
    headerImage: card.headerImage,
    profileImage: card.profileImage,
    companyLogo: card.companyLogo,
    profileImagePosition: card.profileImagePosition,
    profileImageShape: card.profileImageShape,
    allowIndexing: !!card.allowIndexing,
    defaultLang: card.defaultLang || 'de',
    claim: card.claim || '',
    claimEn: card.claimEn || '',
    firstName: card.firstName || '',
    lastName: card.lastName || '',
    company: card.company || '',
    companyPostal: card.companyPostal || '',
    jobTitle: card.jobTitle || '',
    jobTitleEn: card.jobTitleEn || '',
    website: card.website || '',
    street: card.street || '',
    city: card.city || '',
    zip: card.zip || '',
    country: card.country || '',
    location: card.location || '',
    colorScheme: card.colorScheme,
    socials: publicSocials,
    hasEmail: !!(card.email && card.email.trim()),
    hasPhone: !!(card.phone && card.phone.trim()),
    hasWorkPhone: !!(card.workPhone && card.workPhone.trim()),
    hasFax: !!(card.fax && card.fax.trim()),
    hasPgpKey: hasPgpKey(),
    altchaProtected: !!(card.altchaProtected && card.altchaSecret),
    altchaMode: card.altchaMode || 'actions',
    captchaVerified: hasCaptchaBypass(req, card),
    publicUrl: PUBLIC_URL || undefined,
    imageVersions: getImageVersions(card)
  };
  return payload;
}

function toAdminCardPayload(card) {
  const out = { ...card };
  out.hasAltchaSecret = !!(card.altchaSecret && card.altchaSecret.trim());
  delete out.altchaSecret;
  out.hasPgpKey = hasPgpKey();
  out.publicUrl = PUBLIC_URL || undefined;
  out.imageVersions = getImageVersions(card);
  return out;
}

// ---------------------------------------------------------------------------
// Multer Upload Configuration (Memory + MIME filter + Sharp re-encoding)
// ---------------------------------------------------------------------------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 3 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_IMAGE_FIELDS.includes(file.fieldname)) {
      return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
    }
    if (file.mimetype !== 'image/jpeg' && file.mimetype !== 'image/png') {
      const err = new Error('Nur JPEG- oder PNG-Bilder sind erlaubt.');
      err.status = 400;
      return cb(err);
    }
    cb(null, true);
  }
});

// ---------------------------------------------------------------------------
// Public API Routes
// ---------------------------------------------------------------------------
app.get('/api/card', (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  if (isFullPageGateBlocking(req, card)) {
    return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.', altchaRequired: true });
  }
  res.setHeader('Cache-Control', 'private, no-cache');
  return res.json(toPublicCardPayload(card, req));
});

// Dedicated contact reveal endpoint (email, phone, workPhone, fax, and sensitive socials like WhatsApp)
app.post('/api/contact/reveal', revealLimiter, async (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const field = typeof body.field === 'string' ? body.field.trim() : '';

  const isSocialField = field.startsWith('social:');
  const socialService = isSocialField ? field.slice('social:'.length) : '';
  if (isSocialField) {
    if (!ALLOWED_SOCIALS.has(socialService)) {
      return res.status(400).json({ error: 'Ungültiges Feld.' });
    }
  } else if (!ALLOWED_REVEAL_FIELDS.has(field)) {
    return res.status(400).json({ error: 'Ungültiges Feld.' });
  }

  if (isActionCaptchaBlocking(req, card)) {
    const inlinePayload = typeof body.altcha === 'string' ? body.altcha : '';
    if (!inlinePayload) {
      return res.status(403).json({ error: 'Bitte zuerst bestätigen, dass Sie kein Roboter sind.', altchaRequired: true });
    }
    const verified = await verifyAltchaV2Payload(inlinePayload, card.altchaSecret);
    if (!verified.ok) {
      return res.status(verified.reason === 'reused' ? 409 : 403).json({
        error: verified.reason === 'expired' ? 'Challenge abgelaufen.' : 'Verifizierung fehlgeschlagen.',
        altchaRequired: true
      });
    }
    setGateCookie(res, req, card.altchaSecret);
  }

  let value = '';
  if (isSocialField) {
    const match = (card.socials || []).find((s) => s && s.service === socialService && isSafeHttpUrl(s.url));
    value = match ? match.url.trim() : '';
  } else {
    value = typeof card[field] === 'string' ? card[field].trim() : '';
  }
  if (!value) return res.status(404).json({ error: 'Kein Wert hinterlegt.' });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ field, value });
});

// PGP public key download
app.get('/api/pgp', (req, res) => {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
  }
  if (!hasPgpKey()) return res.status(404).send('Kein PGP-Schlüssel hinterlegt');
  const name = card ? [card.firstName, card.lastName].filter(Boolean).join(' ') : 'public-key';
  res.setHeader('Content-Type', 'application/pgp-keys; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + slugifyFilename(name) + '.asc"');
  res.setHeader('Cache-Control', card && card.altchaProtected ? 'private, max-age=3600' : 'public, max-age=3600');
  return res.sendFile(PGP_PATH);
});

// NFC / Event Share Links: /c/:token
app.get('/c/:token', (req, res) => {
  const rawToken = typeof req.params.token === 'string' ? req.params.token.trim() : '';
  if (!rawToken || rawToken.length < 12 || rawToken.length > 128) {
    return res.status(404).send('Ungültiger Link');
  }
  const tokens = loadTokens();
  const rawBuf = Buffer.from(rawToken, 'utf8');
  const match = tokens.find((t) => {
    if (!t || typeof t.token !== 'string') return false;
    const tBuf = Buffer.from(t.token, 'utf8');
    return tBuf.length === rawBuf.length && crypto.timingSafeEqual(tBuf, rawBuf);
  });
  if (!match) return res.status(404).send('Link nicht gefunden oder widerrufen');
  if (match.expiresAt && new Date(match.expiresAt).getTime() < Date.now()) {
    return res.status(410).send('Dieser Link ist abgelaufen');
  }

  match.uses = (Number(match.uses) || 0) + 1;
  saveTokens(tokens);

  if (match.bypassCaptcha) {
    const expiryMs = match.expiresAt
      ? Math.min(new Date(match.expiresAt).getTime(), Date.now() + PASS_COOKIE_DEFAULT_MS)
      : Date.now() + PASS_COOKIE_DEFAULT_MS;
    const maxAge = Math.max(expiryMs - Date.now(), 60 * 1000);
    const val = signCookieValue(PASS_COOKIE_SECRET, { v: 2, t: 'pass', exp: expiryMs });
    res.cookie(PASS_COOKIE_NAME, val, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge,
      secure: shouldUseSecureCookie(req)
    });
  }

  return res.redirect(302, '/');
});

// ---------------------------------------------------------------------------
// vCard Generation (RFC 2426 v3.0 & RFC 6350 v4.0)
// ---------------------------------------------------------------------------
function escapeVcardValue(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function escapeVcardSimple(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function foldVcardLine(line) {
  const maxBytes = 75;
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) return line;
  const parts = [];
  let current = '';
  let currentBytes = 0;
  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length === 0 ? maxBytes : maxBytes - 1;
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current) parts.push(current);
  return parts.join('\r\n ');
}

function parseBirthdayForVcard(str) {
  if (!str || typeof str !== 'string') return null;
  const s = str.trim().replace(/\s/g, '');
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/);
  if (!m) return null;
  const dayNum = parseInt(m[1], 10);
  const monthNum = parseInt(m[2], 10);
  if (monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) return null;
  const yearRaw = m[3];
  if (yearRaw) {
    const fullYear = yearRaw.length === 2
      ? (parseInt(yearRaw, 10) < 50 ? 2000 + parseInt(yearRaw, 10) : 1900 + parseInt(yearRaw, 10))
      : parseInt(yearRaw, 10);
    if (fullYear < 1900 || fullYear > 2100) return null;
    const probe = new Date(Date.UTC(fullYear, monthNum - 1, dayNum));
    if (
      probe.getUTCFullYear() !== fullYear ||
      probe.getUTCMonth() !== monthNum - 1 ||
      probe.getUTCDate() !== dayNum
    ) {
      return null;
    }
    return String(fullYear) + '-' + String(monthNum).padStart(2, '0') + '-' + String(dayNum).padStart(2, '0');
  }
  const probeLeap = new Date(Date.UTC(2000, monthNum - 1, dayNum));
  if (probeLeap.getUTCMonth() !== monthNum - 1 || probeLeap.getUTCDate() !== dayNum) {
    return null;
  }
  return '--' + String(monthNum).padStart(2, '0') + '-' + String(dayNum).padStart(2, '0');
}

async function buildVcard(card, req) {
  const isV4 = card.vcardVersion === '4.0';
  const fullName = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Contact';
  const orgName = (card.companyPostal && card.companyPostal.trim()) ? card.companyPostal.trim() : (card.company || '');
  const lines = [
    'BEGIN:VCARD',
    'VERSION:' + (isV4 ? '4.0' : '3.0'),
    'FN:' + escapeVcardValue(fullName),
    'N:' + escapeVcardValue(card.lastName || '') + ';' + escapeVcardValue(card.firstName || '') + ';;;'
  ];

  const imgPath = safeUploadPath(card.profileImage);
  if (imgPath && fs.existsSync(imgPath)) {
    try {
      const buf = await sharp(imgPath)
        .resize(400, 400, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer();
      if (isV4) {
        lines.push('PHOTO:data:image/jpeg;base64,' + buf.toString('base64'));
      } else {
        lines.push('PHOTO;ENCODING=b;TYPE=JPEG:' + buf.toString('base64'));
      }
    } catch (err) {
      console.error('vCard photo resize error:', err);
    }
  }

  if (orgName) lines.push('ORG:' + escapeVcardValue(orgName));
  if (card.jobTitle) lines.push('TITLE:' + escapeVcardValue(card.jobTitle));

  const formatTel = (type, num) => {
    const clean = escapeVcardSimple(num.replace(/\s+/g, ''));
    if (!clean) return null;
    return isV4
      ? 'TEL;VALUE=uri;TYPE=' + type.toLowerCase() + ':tel:' + clean
      : 'TEL;TYPE=' + type.toUpperCase() + ':' + clean;
  };
  if (card.phone) lines.push(formatTel('CELL', card.phone));
  if (card.workPhone) lines.push(formatTel('WORK', card.workPhone));
  if (card.fax) lines.push(formatTel('FAX', card.fax));

  if (card.email) lines.push((isV4 ? 'EMAIL;TYPE=work:' : 'EMAIL;TYPE=WORK:') + escapeVcardSimple(card.email));
  if (card.privateEmail) lines.push((isV4 ? 'EMAIL;TYPE=home:' : 'EMAIL;TYPE=HOME:') + escapeVcardSimple(card.privateEmail));
  if (card.website && isSafeHttpUrl(card.website)) lines.push('URL:' + escapeVcardSimple(card.website));

  const hasAddress = !!(card.street || card.city || card.zip || card.country);
  if (hasAddress) {
    lines.push(
      (isV4 ? 'ADR;TYPE=work:;;' : 'ADR;TYPE=WORK:;;') +
      escapeVcardValue(card.street || '') + ';' +
      escapeVcardValue(card.city || '') + ';;' +
      escapeVcardValue(card.zip || '') + ';' +
      escapeVcardValue(card.country || '')
    );
  }

  if (hasPgpKey() && req) {
    const pgpUrl = getBaseUrl(req) + '/api/pgp';
    lines.push(isV4 ? 'KEY;MEDIATYPE=application/pgp-keys:' + pgpUrl : 'KEY;TYPE=PGP:' + pgpUrl);
  }

  const bday = parseBirthdayForVcard(card.birthday);
  if (bday) lines.push('BDAY:' + bday);
  if (card.note) lines.push('NOTE:' + escapeVcardValue(card.note));
  lines.push('END:VCARD');

  return lines.filter(Boolean).map(foldVcardLine).join('\r\n') + '\r\n';
}

app.get('/api/vcard', vcardLimiter, async (req, res, next) => {
  try {
    const card = loadCard();
    if (!card) return res.status(404).send('Keine Karte konfiguriert');
    if (isActionCaptchaBlocking(req, card)) {
      const wantsJson = ((req.get('accept') || '').toLowerCase().includes('application/json'));
      if (wantsJson) {
        return res.status(403).json({ error: 'Bitte zuerst bestätigen.', altchaRequired: true });
      }
      return res.redirect(302, '/gate.html?next=' + encodeURIComponent('/api/vcard'));
    }
    const fullName = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'contact';
    const filename = slugifyFilename(fullName) + '.vcf';
    const vcard = await buildVcard(card, req);
    incrementStat('vcardDownloads');
    res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(vcard);
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// ALTCHA v2 Endpoints
// ---------------------------------------------------------------------------
app.get('/api/altcha-challenge', altchaChallengeLimiter, async (req, res) => {
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    return res.status(400).json({ error: 'ALTCHA nicht aktiv' });
  }
  try {
    const challenge = await createAltchaV2Challenge(card.altchaSecret);
    res.setHeader('Cache-Control', 'no-store');
    return res.json(challenge);
  } catch (err) {
    console.error('ALTCHA v2 challenge error:', err);
    return res.status(500).json({ error: 'Challenge konnte nicht erstellt werden' });
  }
});

app.post('/api/altcha-gate', altchaGateLimiter, async (req, res) => {
  const wantsJson = ((req.get('accept') || '').toLowerCase().includes('application/json'));
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    return wantsJson
      ? res.status(400).json({ error: 'ALTCHA nicht aktiv' })
      : res.status(400).send('ALTCHA nicht aktiv');
  }
  const payload = (req.body && typeof req.body.altcha === 'string') ? req.body.altcha : '';
  if (!payload) {
    return wantsJson
      ? res.status(400).json({ error: 'ALTCHA Payload fehlt' })
      : res.status(400).send('ALTCHA Payload fehlt');
  }
  const verified = await verifyAltchaV2Payload(payload, card.altchaSecret);
  if (!verified.ok) {
    const status = verified.reason === 'reused' ? 409 : 403;
    const msg = verified.reason === 'reused'
      ? 'Challenge bereits verwendet'
      : (verified.reason === 'expired' ? 'Challenge abgelaufen' : 'Verifizierung fehlgeschlagen');
    return wantsJson ? res.status(status).json({ error: msg }) : res.status(status).send(msg);
  }
  setGateCookie(res, req, card.altchaSecret);
  const nextPath = safeRedirectPath(req.body && req.body.next);
  if (wantsJson) return res.json({ ok: true, redirect: nextPath });
  return res.redirect(302, nextPath);
});

// ---------------------------------------------------------------------------
// Admin Auth & API Routes
// ---------------------------------------------------------------------------
app.get('/api/admin/auth-info', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    totpRequired: !!ADMIN_TOTP_KEY,
    authenticated: !!(req.session && req.session.admin)
  });
});

app.post('/api/admin/login', loginLimiter, requireSameOrigin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const password = typeof body.password === 'string' ? body.password : '';
  const totp = typeof body.totp === 'string' ? body.totp : '';

  const pwOk = verifyAdminPassword(password);
  const totpOk = verifyTotp(totp);
  if (pwOk && totpOk) {
    req.session = { admin: true };
    return res.json({ ok: true });
  }
  return res.status(401).json({
    error: pwOk && !totpOk ? 'Ungültiger 2FA-Code.' : 'Falsches Passwort.'
  });
});

app.post('/api/admin/logout', requireSameOrigin, (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/admin/card', requireAdmin, (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  res.setHeader('Cache-Control', 'no-store');
  res.json(toAdminCardPayload(card));
});

app.put('/api/admin/card', requireAdmin, requireSameOrigin, (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const email = cleanString(body.email, 254);
  const privateEmail = cleanString(body.privateEmail, 254);
  if (email && !isValidEmail(email)) {
    return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
  }
  if (privateEmail && !isValidEmail(privateEmail)) {
    return res.status(400).json({ error: 'Ungültige private E-Mail-Adresse' });
  }

  const website = cleanString(body.website, 512);
  if (website && !isSafeHttpUrl(website)) {
    return res.status(400).json({ error: 'Ungültige Website-URL (nur http/https erlaubt).' });
  }

  const birthday = cleanString(body.birthday, 20);
  if (birthday && !parseBirthdayForVcard(birthday)) {
    return res.status(400).json({ error: 'Ungültiges Geburtstagsformat (TT.MM oder TT.MM.JJJJ).' });
  }

  // Keep existing secret if client submits empty altchaSecret
  const altchaProtected = !!body.altchaProtected;
  const altchaMode = ALLOWED_ALTCHA_MODES.has(body.altchaMode) ? body.altchaMode : (card.altchaMode || 'actions');
  const submittedSecret = cleanString(body.altchaSecret, 512);
  const altchaSecret = submittedSecret || card.altchaSecret || '';
  if (altchaProtected && !altchaSecret) {
    return res.status(400).json({ error: 'ALTCHA Secret Key fehlt.' });
  }

  const rawColors = body.colorScheme && typeof body.colorScheme === 'object' ? body.colorScheme : {};
  const colorScheme = {};
  for (const key of ['primary', 'secondary', 'accent', 'text', 'textMuted']) {
    const val = typeof rawColors[key] === 'string' ? rawColors[key].trim() : '';
    colorScheme[key] = HEX_COLOR_RE.test(val) ? val : card.colorScheme[key];
  }

  const socials = [];
  if (Array.isArray(body.socials)) {
    for (const item of body.socials) {
      if (!item || typeof item !== 'object') continue;
      const service = typeof item.service === 'string' ? item.service.trim() : '';
      if (!ALLOWED_SOCIALS.has(service)) continue;
      const url = cleanString(item.url, 512);
      if (url && !isSafeHttpUrl(url)) {
        return res.status(400).json({ error: 'Ungültige Social-URL für ' + service + ' (nur http/https erlaubt).' });
      }
      socials.push({ service, url });
    }
  } else {
    socials.push(...(card.socials || []));
  }

  const next = saveCard({
    headerImage: card.headerImage,
    profileImage: card.profileImage,
    companyLogo: card.companyLogo,
    profileImagePosition: ALLOWED_POSITIONS.has(body.profileImagePosition) ? body.profileImagePosition : 'center',
    profileImageShape: ALLOWED_SHAPES.has(body.profileImageShape) ? body.profileImageShape : 'round',
    allowIndexing: !!body.allowIndexing,
    defaultLang: ALLOWED_LANGS.has(body.defaultLang) ? body.defaultLang : 'de',
    claim: cleanString(body.claim, 200),
    claimEn: cleanString(body.claimEn, 200),
    firstName: cleanString(body.firstName, 100),
    lastName: cleanString(body.lastName, 100),
    company: cleanString(body.company, 150),
    companyPostal: cleanString(body.companyPostal, 150),
    jobTitle: cleanString(body.jobTitle, 150),
    jobTitleEn: cleanString(body.jobTitleEn, 150),
    email,
    privateEmail,
    phone: cleanString(body.phone, 50),
    workPhone: cleanString(body.workPhone, 50),
    fax: cleanString(body.fax, 50),
    note: cleanString(body.note, 500),
    vcardVersion: ALLOWED_VCARD_VERSIONS.has(body.vcardVersion) ? body.vcardVersion : '3.0',
    website,
    street: cleanString(body.street, 200),
    city: cleanString(body.city, 100),
    zip: cleanString(body.zip, 20),
    country: cleanString(body.country, 100),
    location: cleanString(body.location, 150),
    birthday,
    colorScheme,
    socials,
    altchaProtected,
    altchaMode,
    altchaSecret
  });

  return res.json(toAdminCardPayload(next));
});

// Rotate ALTCHA secret server-side without returning plaintext to browser
app.post('/api/admin/altcha-secret', requireAdmin, requireSameOrigin, (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  card.altchaSecret = crypto.randomBytes(48).toString('base64url');
  saveCard(card);
  return res.json({ ok: true, hasAltchaSecret: true });
});

// Upload images (generates optimized original + WebP sibling)
app.post('/api/admin/upload', requireAdmin, requireSameOrigin, upload.fields([
  { name: 'headerImage', maxCount: 1 },
  { name: 'profileImage', maxCount: 1 },
  { name: 'companyLogo', maxCount: 1 }
]), async (req, res, next) => {
  try {
    const files = req.files && typeof req.files === 'object' ? req.files : {};
    const card = loadCard() || { ...DEFAULT_CARD };
    let changed = false;

    for (const field of ALLOWED_IMAGE_FIELDS) {
      const list = files[field];
      if (!Array.isArray(list) || list.length === 0) continue;
      const file = list[0];
      const maxDim = IMAGE_MAX_DIMENSIONS[field];

      let meta;
      try {
        meta = await sharp(file.buffer, { limitInputPixels: 40_000_000 }).metadata();
      } catch (e) {
        return res.status(400).json({ error: 'Ungültige Bilddatei für ' + field + '.' });
      }
      if (meta.format !== 'jpeg' && meta.format !== 'png') {
        return res.status(400).json({ error: 'Nur echte JPEG- oder PNG-Bilder sind erlaubt.' });
      }

      const ext = meta.format === 'png' ? '.png' : '.jpg';
      const oldExt = ext === '.png' ? '.jpg' : '.png';
      const filename = field + ext;
      const targetPath = path.join(UPLOADS_PATH, filename);
      const webpPath = path.join(UPLOADS_PATH, field + '.webp');
      const oldPath = path.join(UPLOADS_PATH, field + oldExt);

      const basePipeline = () => sharp(file.buffer, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(maxDim.width, maxDim.height, { fit: 'inside', withoutEnlargement: true });

      const outBuf = ext === '.png'
        ? await basePipeline().png({ compressionLevel: 9 }).toBuffer()
        : await basePipeline().jpeg({ quality: 86, mozjpeg: true }).toBuffer();
      const webpBuf = await basePipeline().webp({ quality: 82 }).toBuffer();

      atomicWriteFileSync(targetPath, outBuf);
      atomicWriteFileSync(webpPath, webpBuf);
      if (fs.existsSync(oldPath)) {
        try { fs.unlinkSync(oldPath); } catch (e) { /* ignore */ }
      }
      card[field] = filename;
      changed = true;
    }

    if (changed) {
      avatarCache.clear();
      qrCache.clear();
      ogCache.clear();
      saveCard(card);
    }

    return res.json({
      headerImage: card.headerImage,
      profileImage: card.profileImage,
      companyLogo: card.companyLogo,
      imageVersions: getImageVersions(card)
    });
  } catch (err) {
    return next(err);
  }
});

// Delete an uploaded image
app.delete('/api/admin/image/:field', requireAdmin, requireSameOrigin, (req, res) => {
  const field = String(req.params.field || '');
  if (!ALLOWED_IMAGE_FIELDS.includes(field)) {
    return res.status(400).json({ error: 'Ungültiges Bildfeld.' });
  }
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  for (const ext of ['.jpg', '.png', '.webp']) {
    const p = path.join(UPLOADS_PATH, field + ext);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch (e) { /* ignore */ }
    }
  }
  card[field] = '';
  avatarCache.clear();
  qrCache.clear();
  ogCache.clear();
  saveCard(card);
  return res.json({
    headerImage: card.headerImage,
    profileImage: card.profileImage,
    companyLogo: card.companyLogo,
    imageVersions: getImageVersions(card)
  });
});

// PGP public key management
app.post('/api/admin/pgp', requireAdmin, requireSameOrigin, (req, res) => {
  const key = req.body && typeof req.body.key === 'string' ? req.body.key.trim() : '';
  if (!key || key.length > 64 * 1024 || !key.includes('BEGIN PGP PUBLIC KEY BLOCK') || !key.includes('END PGP PUBLIC KEY BLOCK')) {
    return res.status(400).json({ error: 'Bitte einen gültigen ASCII-armored PGP Public Key einfügen.' });
  }
  atomicWriteFileSync(PGP_PATH, key + '\n');
  return res.json({ ok: true, hasPgpKey: true });
});

app.delete('/api/admin/pgp', requireAdmin, requireSameOrigin, (req, res) => {
  if (fs.existsSync(PGP_PATH)) {
    try { fs.unlinkSync(PGP_PATH); } catch (e) { /* ignore */ }
  }
  return res.json({ ok: true, hasPgpKey: false });
});

// Share tokens (NFC / Event links)
app.get('/api/admin/tokens', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(loadTokens());
});

app.post('/api/admin/tokens', requireAdmin, requireSameOrigin, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const label = cleanString(body.label, 80) || 'Event-Link';
  const bypassCaptcha = body.bypassCaptcha !== false;
  const expiresHoursRaw = Number(body.expiresHours);
  let expiresAt = null;
  if (Number.isFinite(expiresHoursRaw) && expiresHoursRaw > 0) {
    const clampedHours = Math.min(expiresHoursRaw, 24 * 365);
    expiresAt = new Date(Date.now() + clampedHours * 3600 * 1000).toISOString();
  }
  const tokens = loadTokens();
  if (tokens.length >= 100) {
    return res.status(400).json({ error: 'Maximal 100 aktive Links erlaubt.' });
  }
  const entry = {
    id: crypto.randomBytes(6).toString('hex'),
    label,
    token: crypto.randomBytes(18).toString('base64url'),
    expiresAt,
    bypassCaptcha,
    uses: 0,
    createdAt: new Date().toISOString()
  };
  tokens.unshift(entry);
  saveTokens(tokens);
  return res.status(201).json(entry);
});

app.delete('/api/admin/tokens/:id', requireAdmin, requireSameOrigin, (req, res) => {
  const id = String(req.params.id || '');
  const tokens = loadTokens();
  const next = tokens.filter((t) => t.id !== id);
  if (next.length === tokens.length) return res.status(404).json({ error: 'Link nicht gefunden.' });
  saveTokens(next);
  return res.json({ ok: true });
});

// Privacy-friendly aggregate stats
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(loadStats());
});

app.post('/api/admin/stats/reset', requireAdmin, requireSameOrigin, (req, res) => {
  statsCache = { cardViews: 0, vcardDownloads: 0, qrViews: 0, updatedAt: new Date().toISOString() };
  statsDirty = true;
  flushStats();
  res.json(statsCache);
});

// ---------------------------------------------------------------------------
// QR Code & Dynamic Open Graph Image
// ---------------------------------------------------------------------------
async function sendQrPng(profileUrl, res, isProtected) {
  const card = loadCard();
  const logoPath = card ? safeUploadPath(card.profileImage) : null;
  const logoMtime = logoPath ? getFileMtime(logoPath) : 0;
  const cacheKey = profileUrl + '|' + (logoPath || '') + '|' + logoMtime;

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', isProtected ? 'private, max-age=3600' : 'public, max-age=3600');

  if (qrCache.has(cacheKey)) {
    return res.send(qrCache.get(cacheKey));
  }

  try {
    const size = 400;
    const logoSize = Math.round(size * 0.22);
    const dataUrl = await QRCode.toDataURL(profileUrl, {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: { dark: '#000000', light: '#ffffff' }
    });
    const qrBuf = Buffer.from(dataUrl.replace(/^data:image\/\w+;base64,/, ''), 'base64');

    let finalBuf = qrBuf;
    if (logoPath && logoMtime > 0) {
      const logoBuf = await sharp(logoPath)
        .resize(logoSize, logoSize, { fit: 'cover' })
        .toBuffer();
      const inset = Math.round((size - logoSize) / 2);
      finalBuf = await sharp(qrBuf)
        .composite([{ input: logoBuf, top: inset, left: inset }])
        .png()
        .toBuffer();
    }

    if (qrCache.size >= QR_CACHE_MAX) {
      const firstKey = qrCache.keys().next().value;
      if (firstKey !== undefined) qrCache.delete(firstKey);
    }
    qrCache.set(cacheKey, finalBuf);
    return res.send(finalBuf);
  } catch (err) {
    console.error('QR code error:', err);
    return res.status(500).send('QR-Code konnte nicht erzeugt werden');
  }
}

function isAllowedQrUrl(urlStr, req) {
  if (!isSafeHttpUrl(urlStr) || urlStr.length > 512) return false;
  try {
    const target = new URL(urlStr);
    const allowedHosts = new Set();
    if (PUBLIC_URL) allowedHosts.add(new URL(PUBLIC_URL).host.toLowerCase());
    const reqHost = req.get('host');
    if (reqHost) allowedHosts.add(reqHost.toLowerCase());
    return allowedHosts.has(target.host.toLowerCase());
  } catch (e) {
    return false;
  }
}

app.get('/api/qrcode', qrcodeLimiter, async (req, res) => {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
  }
  const requested = cleanString(req.query.url, 512);
  const profileUrl = requested || getBaseUrl(req) + '/';
  if (!isAllowedQrUrl(profileUrl, req)) {
    return res.status(400).json({ error: 'Ungültige QR-Code-URL.' });
  }
  incrementStat('qrViews');
  return sendQrPng(profileUrl, res, !!(card && card.altchaProtected && card.altchaMode === 'gate'));
});

app.get('/api/admin/qrcode', requireAdmin, qrcodeLimiter, async (req, res) => {
  const profileUrl = cleanString(req.query.url, 512);
  if (!profileUrl || !isSafeHttpUrl(profileUrl)) {
    return res.status(400).send('Ungültiger Parameter url');
  }
  return sendQrPng(profileUrl, res, true);
});

// Auto-generated Open Graph 1200x630 PNG preview image
app.get('/api/og-image.png', async (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).end();
  if (isFullPageGateBlocking(req, card)) return res.status(403).end();

  const imgPath = safeUploadPath(card.profileImage);
  const imgMtime = imgPath ? getFileMtime(imgPath) : 0;
  const cacheKey = crypto.createHash('sha256').update(JSON.stringify({
    fn: card.firstName,
    ln: card.lastName,
    jt: card.jobTitle,
    co: card.company,
    cl: card.claim,
    cs: card.colorScheme,
    im: imgMtime
  })).digest('hex');

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', card.altchaProtected && card.altchaMode === 'gate' ? 'private, max-age=3600' : 'public, max-age=3600');

  if (ogCache.has(cacheKey)) {
    return res.send(ogCache.get(cacheKey));
  }

  try {
    const cs = card.colorScheme || DEFAULT_CARD.colorScheme;
    const primary = HEX_COLOR_RE.test(cs.primary || '') ? cs.primary : '#1a1a2e';
    const secondary = HEX_COLOR_RE.test(cs.secondary || '') ? cs.secondary : '#16213e';
    const accent = HEX_COLOR_RE.test(cs.accent || '') ? cs.accent : '#0f3460';
    const text = HEX_COLOR_RE.test(cs.text || '') ? cs.text : '#eaeaea';
    const muted = HEX_COLOR_RE.test(cs.textMuted || '') ? cs.textMuted : '#a0a0a0';
    const fullName = escapeHtml(([card.firstName, card.lastName].filter(Boolean).join(' ') || 'Visitenkarte').slice(0, 48));
    const role = escapeHtml((card.jobTitle || '').slice(0, 64));
    const company = escapeHtml((card.company || '').slice(0, 64));
    const claim = escapeHtml((card.claim || '').slice(0, 88));

    const svg = `
<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${primary}" />
      <stop offset="100%" stop-color="${secondary}" />
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)" />
  <rect x="0" y="0" width="18" height="630" fill="${accent}" />
  <text x="90" y="235" fill="${text}" font-family="system-ui, -apple-system, sans-serif" font-size="68" font-weight="700">${fullName}</text>
  <text x="90" y="305" fill="${muted}" font-family="system-ui, -apple-system, sans-serif" font-size="34">${role}</text>
  <text x="90" y="362" fill="${accent}" font-family="system-ui, -apple-system, sans-serif" font-size="34" font-weight="600">${company}</text>
  <text x="90" y="455" fill="${muted}" font-family="system-ui, -apple-system, sans-serif" font-size="26" font-style="italic">${claim}</text>
</svg>`.trim();

    let compositeInputs = [];
    if (imgPath && imgMtime > 0) {
      const avatarSize = 260;
      const circleSvg = Buffer.from(`<svg width="${avatarSize}" height="${avatarSize}"><circle cx="${avatarSize / 2}" cy="${avatarSize / 2}" r="${avatarSize / 2}" fill="#fff"/></svg>`);
      const avatarBuf = await sharp(imgPath)
        .resize(avatarSize, avatarSize, { fit: 'cover', position: 'centre' })
        .composite([{ input: circleSvg, blend: 'dest-in' }])
        .png()
        .toBuffer();
      compositeInputs.push({ input: avatarBuf, top: 185, left: 860 });
    }

    const png = await sharp(Buffer.from(svg))
      .composite(compositeInputs)
      .png({ compressionLevel: 9 })
      .toBuffer();

    if (ogCache.size >= OG_CACHE_MAX) {
      const firstKey = ogCache.keys().next().value;
      if (firstKey !== undefined) ogCache.delete(firstKey);
    }
    ogCache.set(cacheKey, png);
    return res.send(png);
  } catch (err) {
    console.error('OG image error:', err);
    return res.status(500).end();
  }
});

// ---------------------------------------------------------------------------
// Optimized Images & WebP Content Negotiation
// ---------------------------------------------------------------------------
app.get('/uploads/:field.:ext', async (req, res, next) => {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return res.status(403).end();
  }
  const field = String(req.params.field || '');
  const extRaw = String(req.params.ext || '').toLowerCase();
  if (!ALLOWED_IMAGE_FIELDS.includes(field) || !['jpg', 'jpeg', 'png', 'webp'].includes(extRaw)) {
    return res.status(404).end();
  }

  const normalizedExt = extRaw === 'jpeg' ? 'jpg' : extRaw;
  const cacheControl = (card && card.altchaProtected && card.altchaMode === 'gate')
    ? 'private, max-age=3600'
    : 'public, max-age=86400';

  // Transparent WebP negotiation when client requests jpg/png
  const wantsWebp = normalizedExt !== 'webp' && (req.get('accept') || '').includes('image/webp');
  const webpPath = path.join(UPLOADS_PATH, field + '.webp');
  if (wantsWebp && field !== 'profileImage' && fs.existsSync(webpPath)) {
    res.setHeader('Vary', 'Accept');
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', cacheControl);
    return res.sendFile(webpPath);
  }

  if (field === 'profileImage') {
    const filePath = safeUploadPath('profileImage.' + (normalizedExt === 'png' ? 'png' : 'jpg'));
    if (!filePath || !fs.existsSync(filePath)) return res.status(404).end();
    const format = wantsWebp ? 'webp' : (normalizedExt === 'png' ? 'png' : 'jpg');
    const mtime = getFileMtime(filePath);
    const cacheKey = filePath + ':' + format + ':' + mtime;

    res.setHeader('Vary', 'Accept');
    res.setHeader('Content-Type', format === 'webp' ? 'image/webp' : (format === 'png' ? 'image/png' : 'image/jpeg'));
    res.setHeader('Cache-Control', cacheControl);

    if (avatarCache.has(cacheKey)) {
      return res.send(avatarCache.get(cacheKey));
    }
    try {
      let img = sharp(filePath).resize(400, 400, { fit: 'cover', position: 'centre' });
      img = format === 'webp'
        ? img.webp({ quality: 82 })
        : (format === 'png' ? img.png({ compressionLevel: 9 }) : img.jpeg({ quality: 82 }));
      const buf = await img.toBuffer();
      if (avatarCache.size >= 12) avatarCache.clear();
      avatarCache.set(cacheKey, buf);
      return res.send(buf);
    } catch (err) {
      console.error('profile avatar resize error:', err);
      return res.sendFile(filePath);
    }
  }

  const origPath = path.join(UPLOADS_PATH, field + '.' + normalizedExt);
  if (!fs.existsSync(origPath)) return next();
  res.setHeader('Vary', 'Accept');
  res.setHeader('Cache-Control', cacheControl);
  return res.sendFile(origPath);
});

app.use('/uploads', (req, res, next) => {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return res.status(403).end();
  }
  next();
}, express.static(UPLOADS_PATH, { dotfiles: 'deny', maxAge: '1d', index: false }));

app.get('/favicon.ico', (req, res) => {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return res.status(204).end();
  }
  if (card && card.profileImage) {
    const p = safeUploadPath(card.profileImage);
    if (p && fs.existsSync(p)) {
      const ext = path.extname(p).toLowerCase();
      res.setHeader('Content-Type', ext === '.png' ? 'image/png' : 'image/jpeg');
      res.setHeader('Cache-Control', (card && card.altchaProtected && card.altchaMode === 'gate') ? 'private, max-age=3600' : 'public, max-age=86400');
      return res.sendFile(p);
    }
  }
  return res.status(204).end();
});

// Dynamic PWA Web App Manifest
app.get('/manifest.webmanifest', (req, res) => {
  const card = loadCard();
  const fullName = card ? ([card.firstName, card.lastName].filter(Boolean).join(' ') || 'Visitenkarte') : 'Visitenkarte';
  const primary = (card && card.colorScheme && HEX_COLOR_RE.test(card.colorScheme.primary || '')) ? card.colorScheme.primary : '#1a1a2e';
  const icons = [];
  if (card && card.profileImage && !isFullPageGateBlocking(req, card)) {
    icons.push({
      src: '/uploads/' + encodeURIComponent(card.profileImage),
      sizes: '400x400',
      type: card.profileImage.endsWith('.png') ? 'image/png' : 'image/jpeg'
    });
  }
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.json({
    name: fullName,
    short_name: fullName.slice(0, 12),
    start_url: '/share',
    display: 'standalone',
    background_color: primary,
    theme_color: primary,
    icons
  });
});

// ---------------------------------------------------------------------------
// HTML Page Routes (Index, Gate, Share, Robots)
// ---------------------------------------------------------------------------
function serveGatePage(req, res) {
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    return res.redirect(302, '/');
  }
  let html;
  try {
    html = fs.readFileSync(GATE_PATH, 'utf8');
  } catch (e) {
    return res.status(500).send('Gate-Seite nicht gefunden');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  return res.send(html);
}

function serveIndexPage(req, res) {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return serveGatePage(req, res);
  }
  let html;
  try {
    html = fs.readFileSync(INDEX_PATH, 'utf8');
  } catch (e) {
    return res.status(500).send('Seite nicht gefunden');
  }

  // Count non-crawler, non-admin-preview views
  if (!isCrawler(req) && req.query.preview !== '1') {
    incrementStat('cardViews');
  }

  const allowIndexing = !!(card && card.allowIndexing);
  const baseUrl = getBaseUrl(req);
  const nonce = escapeHtml(res.locals.cspNonce || '');

  if (allowIndexing && card) {
    res.setHeader('X-Robots-Tag', 'index, follow');
    const title = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Visitenkarte';
    const description = (card.claim || '') + (card.company ? ' – ' + card.company : '') || title + ' – Digitale Visitenkarte';
    const ogImgUrl = baseUrl + '/api/og-image.png';
    const locale = card.defaultLang === 'en' ? 'en_US' : 'de_DE';
    const meta = [
      '<meta name="robots" content="index, follow">',
      '<meta name="description" content="' + escapeHtml(description) + '">',
      '<link rel="canonical" href="' + escapeHtml(baseUrl + '/') + '">',
      '<meta property="og:type" content="profile">',
      '<meta property="og:title" content="' + escapeHtml(title) + '">',
      '<meta property="og:description" content="' + escapeHtml(description) + '">',
      '<meta property="og:url" content="' + escapeHtml(baseUrl + '/') + '">',
      '<meta property="og:locale" content="' + locale + '">',
      '<meta property="og:image" content="' + escapeHtml(ogImgUrl) + '">',
      '<meta property="og:image:width" content="1200">',
      '<meta property="og:image:height" content="630">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="' + escapeHtml(title) + '">',
      '<meta name="twitter:description" content="' + escapeHtml(description) + '">',
      '<meta name="twitter:image" content="' + escapeHtml(ogImgUrl) + '">'
    ].join('\n  ');
    html = html.replace('</head>', '\n  ' + meta + '\n</head>');

    // JSON-LD structured data (without exposing unrevealed email/phone/privateEmail)
    const ldObj = {
      '@context': 'https://schema.org',
      '@type': 'Person',
      name: title,
      jobTitle: card.jobTitle || undefined,
      worksFor: card.company ? { '@type': 'Organization', name: card.company } : undefined,
      url: card.website && isSafeHttpUrl(card.website) ? card.website : baseUrl + '/',
      image: card.profileImage ? baseUrl + '/uploads/' + encodeURIComponent(card.profileImage) : undefined,
      address: (card.city || card.street) ? {
        '@type': 'PostalAddress',
        streetAddress: card.street || undefined,
        postalCode: card.zip || undefined,
        addressLocality: card.city || undefined,
        addressCountry: card.country || undefined
      } : undefined
    };
    const ldJson = JSON.stringify(ldObj).replace(/</g, '\\u003c');
    html = html.replace('</head>', '\n  <script type="application/ld+json" nonce="' + nonce + '">' + ldJson + '</script>\n</head>');
  } else {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    html = html.replace('</head>', '\n  <meta name="robots" content="noindex, nofollow">\n</head>');
  }

  if (card) {
    const clientCard = toPublicCardPayload(card, req);
    const cardJson = JSON.stringify(clientCard)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    html = html.replace('<body>', '<body>\n<script nonce="' + nonce + '">window.__CARD__=' + cardJson + ';</script>');
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-cache');
  return res.send(html);
}

app.get('/', serveIndexPage);
app.get('/index.html', serveIndexPage);
app.get('/gate.html', serveGatePage);

app.get('/share', (req, res) => {
  const card = loadCard();
  if (isFullPageGateBlocking(req, card)) {
    return serveGatePage(req, res);
  }
  res.setHeader('Cache-Control', 'private, no-cache');
  return res.sendFile(SHARE_PATH);
});

app.get('/robots.txt', (req, res) => {
  const card = loadCard();
  const allowIndexing = !!(card && card.allowIndexing);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (allowIndexing) {
    return res.send('User-agent: *\nAllow: /\nDisallow: /admin.html\nDisallow: /api/admin/\n');
  }
  return res.send('User-agent: *\nDisallow: /\n');
});

app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false }));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Nicht gefunden' });
});

app.use((req, res) => {
  res.status(404).setHeader('Content-Type', 'text/plain; charset=utf-8').send('404 – Nicht gefunden');
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE'
      ? 'Datei ist zu groß (maximal 5 MB).'
      : 'Ungültiger Datei-Upload.';
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Ungültiges JSON.' });
  }
  const status = (err && typeof err.status === 'number' && err.status >= 400 && err.status < 600) ? err.status : 500;
  if (status >= 500) console.error('[ERROR] Unhandled error:', err);
  return res.status(status).json({ error: status >= 500 ? 'Interner Serverfehler.' : (err.message || 'Fehlerhafte Anfrage.') });
});

const server = app.listen(PORT, () => {
  console.log('Server listening on port', PORT);
});

function shutdown(signal) {
  console.log('[INFO] Received ' + signal + ', shutting down gracefully...');
  flushStats();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => {
    console.error('[ERROR] Forced shutdown after timeout.');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
