const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const REFRESH_COOKIE_NAME = 'appointease_refresh_token';

const getJwtSecret = () =>
  process.env.JWT_SECRET || 'development_appointease_secret_key_change_in_prod';

const getRefreshJwtSecret = () =>
  process.env.JWT_REFRESH_SECRET || 'development_appointease_refresh_secret_key_change_in_prod';

/**
 * Parse duration string (e.g. '7d', '24h', '30m', '60s', or numeric seconds) to milliseconds
 */
const parseExpiryToMs = (value, defaultMs = 7 * 24 * 60 * 60 * 1000) => {
  if (!value) return defaultMs;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value * 1000;
  }
  const str = String(value).trim();
  if (/^\d+$/.test(str)) {
    return parseInt(str, 10) * 1000;
  }
  const match = str.match(/^(\d+)\s*(s|m|h|d)$/i);
  if (!match) return defaultMs;

  const amount = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000
  };
  return amount * (multipliers[unit] || 1000);
};

/**
 * Sign short-lived JWT access token
 */
const signAccessToken = (user) => {
  return jwt.sign(
    {
      id: user._id ? user._id.toString() : user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      approvalStatus: user.approvalStatus || 'APPROVED'
    },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '30m' }
  );
};

/**
 * Sign cryptographically unique JWT refresh token bound to a sessionId
 */
const signRefreshToken = (user, sessionId) => {
  const expiresIn = process.env.JWT_REFRESH_EXPIRES_IN || '7d';
  const jti = crypto.randomBytes(16).toString('hex');
  return jwt.sign(
    {
      id: user._id ? user._id.toString() : user.id,
      sessionId,
      jti,
      type: 'refresh'
    },
    getRefreshJwtSecret(),
    { expiresIn }
  );
};

/**
 * Verify JWT refresh token signature and type
 */
const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, getRefreshJwtSecret());
  if (!decoded || decoded.type !== 'refresh' || !decoded.id || !decoded.sessionId) {
    const err = new Error('Invalid refresh token payload');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Compute SHA-256 hex digest of a token for safe DB storage
 */
const hashToken = (token) => {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
};

/**
 * Parse Cookie header string into key-value map
 */
const parseCookies = (cookieHeader) => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  });
  return cookies;
};

/**
 * Build consistent cookie options for local HTTP dev vs production HTTPS cross-origin
 */
const getRefreshCookieOptions = () => {
  const isProd = process.env.NODE_ENV === 'production';
  const maxAge = parseExpiryToMs(process.env.JWT_REFRESH_EXPIRES_IN || '7d');

  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    path: '/api/auth',
    maxAge
  };
};

const setRefreshTokenCookie = (res, token) => {
  res.cookie(REFRESH_COOKIE_NAME, token, getRefreshCookieOptions());
};

const clearRefreshTokenCookie = (res) => {
  const { maxAge, ...clearOpts } = getRefreshCookieOptions();
  res.clearCookie(REFRESH_COOKIE_NAME, clearOpts);
};

module.exports = {
  REFRESH_COOKIE_NAME,
  getJwtSecret,
  getRefreshJwtSecret,
  parseExpiryToMs,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  hashToken,
  parseCookies,
  getRefreshCookieOptions,
  setRefreshTokenCookie,
  clearRefreshTokenCookie
};
