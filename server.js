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

const PORT = parseInt(process.env.PORT || '7766', 10) || 7766;
const IS_PROD = process.env.NODE_ENV === 'production';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/$/, '');
const DATA_PATH = path.join(__dirname, 'data', 'card.json');
const UPLOADS_PATH = path.join(__dirname, 'uploads');
const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');
const GATE_PATH = path.join(PUBLIC_DIR, 'gate.html');
const SHARE_PATH = path.join(PUBLIC_DIR, 'share.html');

const GATE_COOKIE_NAME = 'acv_gate';
const GATE_COOKIE_MAX_AGE_MS = 30 * 60 * 1000; // 30 Minuten
const ALTCHA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 Minuten
const ALTCHA_REPLAY_TTL_MS = 10 * 60 * 1000; // 10 Minuten (> Challenge-TTL)
const ALTCHA_REPLAY_CACHE_MAX = 10000;
const ALTCHA_DEBUG = process.env.ALTCHA_DEBUG === '1';
const QR_CACHE_MAX = 50;

const ALLOWED_IMAGE_FIELDS = ['headerImage', 'profileImage', 'companyLogo'];
const UPLOAD_FILENAME_RE = /^(headerImage|profileImage|companyLogo)\.(jpg|png)$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALLOWED_POSITIONS = new Set(['left', 'center', 'right']);
const ALLOWED_SHAPES = new Set(['round', 'square']);
const ALLOWED_SOCIALS = new Set([
  'linkedin', 'mastodon', 'signal', 'x', 'github',
  'instagram', 'facebook', 'telegram', 'whatsapp', 'xing', 'website'
]);

const IMAGE_MAX_DIMENSIONS = {
  headerImage: { width: 1920, height: 1080 },
  profileImage: { width: 1024, height: 1024 },
  companyLogo: { width: 1024, height: 1024 }
};

// ADMIN_PASSWORD: fail fast in production if unset; never silently default to "admin"
let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
if (!ADMIN_PASSWORD) {
  if (IS_PROD) {
    console.error('[FATAL] ADMIN_PASSWORD must be set in production.');
    process.exit(1);
  }
  ADMIN_PASSWORD = crypto.randomBytes(16).toString('base64url');
  console.warn('[WARN] ADMIN_PASSWORD not set. Generated temporary dev password: ' + ADMIN_PASSWORD);
}
const ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update(ADMIN_PASSWORD, 'utf8').digest();

// SESSION_SECRET: never derive from ADMIN_PASSWORD
let SESSION_SECRET = (process.env.SESSION_SECRET || '').trim();
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[WARN] SESSION_SECRET not set. Generated ephemeral secret (admin sessions reset on restart).');
}

// COOKIE_SECURE: explicit true/false, otherwise auto based on PUBLIC_URL / req.secure
const COOKIE_SECURE_ENV = (process.env.COOKIE_SECURE || '').trim().toLowerCase();
const PUBLIC_URL_IS_HTTPS = /^https:\/\//i.test(PUBLIC_URL);

function shouldUseSecureCookie(req) {
  if (COOKIE_SECURE_ENV === 'true' || COOKIE_SECURE_ENV === '1') return true;
  if (COOKIE_SECURE_ENV === 'false' || COOKIE_SECURE_ENV === '0') return false;
  return PUBLIC_URL_IS_HTTPS || !!(req && req.secure);
}

const app = express();
app.disable('x-powered-by');

// Trust proxy configuration (default: 1 hop when TRUST_PROXY unset in prod, 0 in dev)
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

// In-memory rate limiter (bounded map with periodic cleanup)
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
const qrcodeLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 60 });
const vcardLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });

// Security headers (with per-request nonce for SSR card JSON script)
app.use((req, res, next) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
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
      "frame-ancestors 'none'",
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

// Healthcheck endpoint (before logging/auth/gate)
app.get('/healthz', (req, res) => {
  res.json({ ok: true });
});

// Globales Request-Logging (sichtbar in docker compose logs)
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

// ALTCHA Client-Debug (registered before global json parser so 16kb limit is enforced)
app.post('/api/altcha-client-log', altchaLogLimiter, express.json({ limit: '16kb' }), (req, res) => {
  if (!ALTCHA_DEBUG) return res.status(204).end();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const event = sanitizeLogValue(body.event || 'unknown', 64);
  const detail = body.detail && typeof body.detail === 'object' ? body.detail : {};
  const safe = {
    state: detail.state != null ? sanitizeLogValue(detail.state, 32) : null,
    message: detail.message != null ? sanitizeLogValue(detail.message, 120) : null,
    payloadLength: typeof detail.payloadLength === 'number' ? detail.payloadLength : null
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

if (!fs.existsSync(path.dirname(DATA_PATH))) fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
if (!fs.existsSync(UPLOADS_PATH)) fs.mkdirSync(UPLOADS_PATH, { recursive: true });

const usedAltchaPayloads = new Map();
const avatarCache = new Map();
const qrCache = new Map();
let cardCache = { data: null, mtimeMs: -1 };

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
  socials: [
    { service: 'linkedin', url: '' },
    { service: 'mastodon', url: '' },
    { service: 'signal', url: '' },
    { service: 'x', url: '' },
    { service: 'github', url: '' },
    { service: 'website', url: '' }
  ],
  altchaProtected: false,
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

function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const card = { ...DEFAULT_CARD, ...raw };
  card.headerImage = sanitizeImageFilename(raw.headerImage);
  card.profileImage = sanitizeImageFilename(raw.profileImage);
  card.companyLogo = sanitizeImageFilename(raw.companyLogo);
  card.altchaProtected = !!raw.altchaProtected;
  card.altchaSecret = typeof raw.altchaSecret === 'string' ? raw.altchaSecret : '';
  card.allowIndexing = !!raw.allowIndexing;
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

function saveCard(data) {
  const normalized = normalizeCard(data) || DEFAULT_CARD;
  atomicWriteFileSync(DATA_PATH, JSON.stringify(normalized, null, 2));
  try {
    const stat = fs.statSync(DATA_PATH);
    cardCache = { data: normalized, mtimeMs: stat.mtimeMs };
  } catch (e) {
    cardCache = { data: normalized, mtimeMs: -1 };
  }
  return normalized;
}

function ensureCard() {
  if (!loadCard()) {
    saveCard(DEFAULT_CARD);
  }
}

ensureCard();

function signGateCookie(secret, maxAgeMs) {
  const payload = { v: 1, exp: Date.now() + maxAgeMs };
  const str = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', secret).update(str).digest('hex');
  return Buffer.from(str, 'utf8').toString('base64url') + '.' + sig;
}

function verifyGateCookie(secret, cookie) {
  if (!cookie || typeof cookie !== 'string' || !secret) return false;
  const parts = cookie.split('.');
  if (parts.length !== 2) return false;
  try {
    const sigBuf = Buffer.from(parts[1], 'hex');
    const str = Buffer.from(parts[0], 'base64url').toString('utf8');
    const payload = JSON.parse(str);
    if (payload.v !== 1 || typeof payload.exp !== 'number' || payload.exp < Date.now()) return false;
    const expected = crypto.createHmac('sha256', secret).update(str).digest();
    if (sigBuf.length !== expected.length) return false;
    return crypto.timingSafeEqual(sigBuf, expected);
  } catch (e) {
    return false;
  }
}

function hasValidGateCookie(req, secret) {
  const cookie = req.cookies && req.cookies[GATE_COOKIE_NAME];
  return verifyGateCookie(secret, cookie);
}

function isGateBlocking(req, card) {
  return !!(card && card.altchaProtected && card.altchaSecret && !hasValidGateCookie(req, card.altchaSecret));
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
  return crypto.createHash('sha256').update(String(payload || '')).digest('hex');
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

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ error: 'Nicht autorisiert' });
}

// Crawler-Erkennung (User-Agent), um Social-Links nicht an Suchmaschinen auszuliefern
function isCrawler(req) {
  const ua = (req.get('User-Agent') || '').toLowerCase();
  return /googlebot|bingbot|slurp|duckduckbot|yandex|baiduspider|facebookexternalhit|twitterbot|rogerbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest|slackbot|vkshare|w3c_validator|whatsapp|sogou|applebot|petalbot/i.test(ua);
}

function toPublicCardPayload(card, req) {
  const payload = { ...card };
  delete payload.altchaSecret;
  delete payload.privateEmail;
  payload.altchaProtected = !!payload.altchaProtected;
  payload.publicUrl = PUBLIC_URL || undefined;
  payload.imageVersions = getImageVersions(card);
  if (isCrawler(req) && Array.isArray(payload.socials)) {
    payload.socials = payload.socials.map((s) => ({ service: s.service, url: '' }));
  }
  return payload;
}

// Public: card data (enforces ALTCHA gate when enabled)
app.get('/api/card', (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  if (isGateBlocking(req, card)) {
    return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
  }
  res.setHeader('Cache-Control', card.altchaProtected ? 'private, no-store' : 'public, max-age=60');
  return res.json(toPublicCardPayload(card, req));
});

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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

async function buildVcard(card) {
  const fullName = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Contact';
  const orgName = (card.companyPostal && card.companyPostal.trim()) ? card.companyPostal.trim() : (card.company || '');
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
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
      lines.push('PHOTO;ENCODING=b;TYPE=JPEG:' + buf.toString('base64'));
    } catch (err) {
      console.error('vCard photo resize error:', err);
    }
  }

  if (orgName) lines.push('ORG:' + escapeVcardValue(orgName));
  if (card.jobTitle) lines.push('TITLE:' + escapeVcardValue(card.jobTitle));
  if (card.phone) lines.push('TEL;TYPE=CELL:' + escapeVcardSimple(card.phone.replace(/\s+/g, '')));
  if (card.email) lines.push('EMAIL;TYPE=WORK:' + escapeVcardSimple(card.email));
  if (card.privateEmail) lines.push('EMAIL;TYPE=HOME:' + escapeVcardSimple(card.privateEmail));
  if (card.website && isSafeHttpUrl(card.website)) lines.push('URL:' + escapeVcardSimple(card.website));

  const hasAddress = !!(card.street || card.city || card.zip || card.country);
  if (hasAddress) {
    lines.push(
      'ADR;TYPE=WORK:;;' +
      escapeVcardValue(card.street || '') + ';' +
      escapeVcardValue(card.city || '') + ';;' +
      escapeVcardValue(card.zip || '') + ';' +
      escapeVcardValue(card.country || '')
    );
  }

  const bday = parseBirthdayForVcard(card.birthday);
  if (bday) lines.push('BDAY:' + bday);
  lines.push('END:VCARD');

  return lines.map(foldVcardLine).join('\r\n') + '\r\n';
}

function sendVcard(res, vcard) {
  res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="contact.vcf"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(vcard);
}

async function verifyAltchaPayload(payload, secret) {
  if (!payload || typeof payload !== 'string' || !secret) return false;
  try {
    const result = await verifySolution(payload, secret, true);
    if (ALTCHA_DEBUG) {
      console.log('[ALTCHA] verify(v1) result=' + !!result + ' payloadLength=' + payload.length);
    }
    return !!result;
  } catch (err) {
    console.error('ALTCHA verify error:', err);
    return false;
  }
}

// Public: vCard download (enforces ALTCHA gate when enabled)
app.get('/api/vcard', vcardLimiter, async (req, res, next) => {
  try {
    const card = loadCard();
    if (!card) return res.status(404).send('Keine Karte konfiguriert');
    if (isGateBlocking(req, card)) {
      return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
    }
    const vcard = await buildVcard(card);
    return sendVcard(res, vcard);
  } catch (err) {
    return next(err);
  }
});

// ALTCHA: Challenge für das Widget (with explicit expiry)
app.get('/api/altcha-challenge', altchaChallengeLimiter, async (req, res) => {
  const card = loadCard();
  if (!card || !card.altchaProtected || !card.altchaSecret) {
    return res.status(400).json({ error: 'ALTCHA nicht aktiv' });
  }
  try {
    const challenge = await createChallenge({
      hmacKey: card.altchaSecret,
      algorithm: 'SHA-256',
      maxNumber: 200000,
      expires: new Date(Date.now() + ALTCHA_CHALLENGE_TTL_MS)
    });
    if (ALTCHA_DEBUG) {
      console.log(
        '[ALTCHA] challenge(v1) created algorithm=' + challenge.algorithm +
        ' maxnumber=' + challenge.maxnumber +
        ' hasSignature=' + !!challenge.signature
      );
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json(challenge);
  } catch (err) {
    console.error('ALTCHA challenge error:', err);
    return res.status(500).json({ error: 'Challenge konnte nicht erstellt werden' });
  }
});

// ALTCHA-Gate bestanden -> Cookie setzen
app.post('/api/altcha-gate', altchaGateLimiter, async (req, res) => {
  const wantsJson = ((req.get('accept') || '').toLowerCase().indexOf('application/json') !== -1);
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
  if (isAltchaPayloadReused(payload)) {
    return wantsJson
      ? res.status(409).json({ error: 'Challenge bereits verwendet' })
      : res.status(409).send('Challenge bereits verwendet');
  }
  const ok = await verifyAltchaPayload(payload, card.altchaSecret);
  if (!ok) {
    return wantsJson
      ? res.status(403).json({ error: 'Verifizierung fehlgeschlagen' })
      : res.status(403).send('Verifizierung fehlgeschlagen');
  }
  rememberUsedAltchaPayload(payload);
  const cookieVal = signGateCookie(card.altchaSecret, GATE_COOKIE_MAX_AGE_MS);
  res.cookie(GATE_COOKIE_NAME, cookieVal, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: GATE_COOKIE_MAX_AGE_MS,
    secure: shouldUseSecureCookie(req)
  });
  if (wantsJson) return res.json({ redirect: '/' });
  return res.redirect(302, '/');
});

// Admin login (timing-safe comparison + rate limited)
app.post('/api/admin/login', loginLimiter, (req, res) => {
  const password = (req.body && typeof req.body.password === 'string') ? req.body.password : '';
  const inputHash = crypto.createHash('sha256').update(password, 'utf8').digest();
  if (crypto.timingSafeEqual(inputHash, ADMIN_PASSWORD_HASH)) {
    req.session = { admin: true };
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'Falsches Passwort' });
});

app.post('/api/admin/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

// Admin: get full card
app.get('/api/admin/card', requireAdmin, (req, res) => {
  const card = loadCard();
  if (!card) return res.status(404).json({ error: 'Keine Karte konfiguriert' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ...card,
    publicUrl: PUBLIC_URL || undefined,
    imageVersions: getImageVersions(card)
  });
});

// Admin: update card (strict field allowlist & validation)
app.put('/api/admin/card', requireAdmin, (req, res) => {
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

  const altchaProtected = !!body.altchaProtected;
  const altchaSecret = cleanString(body.altchaSecret, 512);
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
    claim: cleanString(body.claim, 200),
    firstName: cleanString(body.firstName, 100),
    lastName: cleanString(body.lastName, 100),
    company: cleanString(body.company, 150),
    companyPostal: cleanString(body.companyPostal, 150),
    jobTitle: cleanString(body.jobTitle, 150),
    email,
    privateEmail,
    phone: cleanString(body.phone, 50),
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
    altchaSecret
  });

  return res.json({
    ...next,
    publicUrl: PUBLIC_URL || undefined,
    imageVersions: getImageVersions(next)
  });
});

// Admin: upload images (validated & re-encoded via sharp to strip EXIF/GPS)
app.post('/api/admin/upload', requireAdmin, upload.fields([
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
      const oldPath = path.join(UPLOADS_PATH, field + oldExt);

      let pipeline = sharp(file.buffer, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(maxDim.width, maxDim.height, { fit: 'inside', withoutEnlargement: true });
      if (ext === '.png') {
        pipeline = pipeline.png({ compressionLevel: 9 });
      } else {
        pipeline = pipeline.jpeg({ quality: 86, mozjpeg: true });
      }
      const outBuf = await pipeline.toBuffer();
      atomicWriteFileSync(targetPath, outBuf);
      if (fs.existsSync(oldPath)) {
        try { fs.unlinkSync(oldPath); } catch (e) { /* ignore */ }
      }
      card[field] = filename;
      changed = true;
    }

    if (changed) {
      avatarCache.clear();
      qrCache.clear();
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

// QR-Code als PNG (cached, bounded)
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
    if (PUBLIC_URL) {
      allowedHosts.add(new URL(PUBLIC_URL).host.toLowerCase());
    }
    const reqHost = req.get('host');
    if (reqHost) allowedHosts.add(reqHost.toLowerCase());
    return allowedHosts.has(target.host.toLowerCase());
  } catch (e) {
    return false;
  }
}

// Public: QR-Code (restricted to app origin + gate-enforced + rate-limited)
app.get('/api/qrcode', qrcodeLimiter, async (req, res) => {
  const card = loadCard();
  if (isGateBlocking(req, card)) {
    return res.status(403).json({ error: 'Bitte zuerst die Seite aufrufen und bestätigen.' });
  }
  const requested = cleanString(req.query.url, 512);
  const profileUrl = requested || getBaseUrl(req) + '/';
  if (!isAllowedQrUrl(profileUrl, req)) {
    return res.status(400).json({ error: 'Ungültige QR-Code-URL.' });
  }
  return sendQrPng(profileUrl, res, !!(card && card.altchaProtected));
});

// Admin: QR-Code (allows any valid http/https URL for the admin owner)
app.get('/api/admin/qrcode', requireAdmin, qrcodeLimiter, async (req, res) => {
  const profileUrl = cleanString(req.query.url, 512);
  if (!profileUrl || !isSafeHttpUrl(profileUrl)) {
    return res.status(400).send('Ungültiger Parameter url');
  }
  return sendQrPng(profileUrl, res, true);
});

// Static: optimiertes Profilbild (Avatar) – cached & gate-enforced
app.get('/uploads/profileImage.:ext', async (req, res) => {
  const card = loadCard();
  if (isGateBlocking(req, card)) {
    return res.status(403).end();
  }
  const extRaw = String(req.params.ext || '').toLowerCase();
  if (extRaw !== 'jpg' && extRaw !== 'jpeg' && extRaw !== 'png') {
    return res.status(404).end();
  }
  const normalizedExt = extRaw === 'png' ? 'png' : 'jpg';
  const filename = 'profileImage.' + normalizedExt;
  const filePath = safeUploadPath(filename);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).end();

  const mtime = getFileMtime(filePath);
  const cacheKey = filename + ':' + mtime;
  const contentType = normalizedExt === 'png' ? 'image/png' : 'image/jpeg';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', (card && card.altchaProtected) ? 'private, max-age=3600' : 'public, max-age=86400');

  if (avatarCache.has(cacheKey)) {
    return res.send(avatarCache.get(cacheKey));
  }

  try {
    let img = sharp(filePath).resize(400, 400, { fit: 'cover', position: 'centre' });
    img = normalizedExt === 'png' ? img.png({ compressionLevel: 9 }) : img.jpeg({ quality: 82 });
    const buf = await img.toBuffer();
    avatarCache.clear();
    avatarCache.set(cacheKey, buf);
    return res.send(buf);
  } catch (err) {
    console.error('profile avatar resize error:', err);
    return res.sendFile(filePath);
  }
});

// Static: uploads (gate-enforced, dotfiles denied)
app.use('/uploads', (req, res, next) => {
  const card = loadCard();
  if (isGateBlocking(req, card)) {
    return res.status(403).end();
  }
  next();
}, express.static(UPLOADS_PATH, {
  dotfiles: 'deny',
  maxAge: '1d',
  index: false
}));

// Favicon: profile image (respects gate)
app.get('/favicon.ico', (req, res) => {
  const card = loadCard();
  if (isGateBlocking(req, card)) {
    return res.status(204).end();
  }
  if (card && card.profileImage) {
    const p = safeUploadPath(card.profileImage);
    if (p && fs.existsSync(p)) {
      const ext = path.extname(p).toLowerCase();
      res.setHeader('Content-Type', ext === '.png' ? 'image/png' : 'image/jpeg');
      res.setHeader('Cache-Control', (card && card.altchaProtected) ? 'private, max-age=3600' : 'public, max-age=86400');
      return res.sendFile(p);
    }
  }
  return res.status(204).end();
});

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
  if (isGateBlocking(req, card)) {
    return serveGatePage(req, res);
  }
  let html;
  try {
    html = fs.readFileSync(INDEX_PATH, 'utf8');
  } catch (e) {
    return res.status(500).send('Seite nicht gefunden');
  }
  const allowIndexing = !!(card && card.allowIndexing);
  const baseUrl = getBaseUrl(req);

  if (allowIndexing && card) {
    res.setHeader('X-Robots-Tag', 'index, follow');
    const title = [card.firstName, card.lastName].filter(Boolean).join(' ') || 'Visitenkarte';
    const description = (card.claim || '') + (card.company ? ' – ' + card.company : '') || title + ' – Digitale Visitenkarte';
    const imageUrl = card.profileImage
      ? baseUrl + '/uploads/' + encodeURIComponent(card.profileImage)
      : (card.headerImage ? baseUrl + '/uploads/' + encodeURIComponent(card.headerImage) : '');
    let meta = [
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

  if (card) {
    const clientCard = toPublicCardPayload(card, req);
    const cardJson = JSON.stringify(clientCard)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const nonce = escapeHtml(res.locals.cspNonce || '');
    html = html.replace('<body>', '<body>\n<script nonce="' + nonce + '">window.__CARD__=' + cardJson + ';</script>');
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', (card && card.altchaProtected) ? 'private, no-store' : 'no-cache');
  return res.send(html);
}

app.get('/', serveIndexPage);
app.get('/index.html', serveIndexPage);
app.get('/gate.html', serveGatePage);

app.get('/share', (req, res) => {
  const card = loadCard();
  if (isGateBlocking(req, card)) {
    return serveGatePage(req, res);
  }
  res.setHeader('Cache-Control', (card && card.altchaProtected) ? 'private, no-store' : 'no-cache');
  return res.sendFile(SHARE_PATH);
});

app.get('/robots.txt', (req, res) => {
  const card = loadCard();
  const allowIndexing = !!(card && card.allowIndexing);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (allowIndexing) {
    return res.send('User-agent: *\nAllow: /\n');
  }
  return res.send('User-agent: *\nDisallow: /\n');
});

app.use(express.static(PUBLIC_DIR, {
  dotfiles: 'deny',
  index: false
}));

// Unknown API routes -> 404 JSON
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Nicht gefunden' });
});

// Unknown routes -> 404 (never bypass gate with raw index.html)
app.use((req, res) => {
  res.status(404).setHeader('Content-Type', 'text/plain; charset=utf-8').send('404 – Nicht gefunden');
});

// Centralized error handler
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
