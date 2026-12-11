'use strict';

const jwt = require('jsonwebtoken');
const GoogleLoginExchange = require('../models/GoogleLoginExchange');
const UserSession = require('../models/UserSession');
const { generateRawToken, hashToken } = require('../utils/userAuthTokens');
const { resolveUserFromToken } = require('../utils/resolveUserFromToken');
const { normalizeSessionVersion } = require('./sessionService');

const GOOGLE_EXCHANGE_TTL_MS = 60 * 1000;

function plainSessionPayload(sessionPayload) {
  return JSON.parse(JSON.stringify(sessionPayload));
}

/**
 * Store the already-issued login payload. Does not admit another session.
 * @returns {Promise<{ rawCode: string }>}
 */
async function issueGoogleLoginExchange(sessionPayload) {
  if (!sessionPayload?.token) {
    throw new Error('Google login exchange requires an issued session');
  }
  const rawCode = generateRawToken();
  await GoogleLoginExchange.create({
    codeHash: hashToken(rawCode),
    expiresAt: new Date(Date.now() + GOOGLE_EXCHANGE_TTL_MS),
    sessionPayload: plainSessionPayload(sessionPayload)
  });
  return { rawCode };
}

/**
 * Confirm the JWT still matches the admitted UserSession.
 * Uses resolveUserFromToken → validateAuthSession for user id, revocation,
 * and session version, then checks organization id on the session row.
 */
async function assertStoredSession(sessionPayload) {
  const token = sessionPayload?.token;
  if (!token || !process.env.JWT_SECRET) return false;

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return false;
  }
  if (!decoded?.id || !decoded.jti || decoded.sv == null || decoded.organizationId == null || decoded.organizationId === '') {
    return false;
  }

  let user;
  try {
    user = await resolveUserFromToken(token);
  } catch (err) {
    if (err && (err.status === 401 || err.code === 'SESSION_INVALID' || err.code === 'SESSION_REVOKED')) {
      return false;
    }
    throw err;
  }
  if (!user) return false;
  if (String(user._id) !== String(decoded.id)) return false;
  if (String(user.organizationId) !== String(decoded.organizationId)) return false;

  const session = await UserSession.findOne({ sessionId: String(decoded.jti) })
    .select('userId organizationId authSessionVersion revokedAt')
    .lean();
  if (!session || session.revokedAt) return false;
  if (String(session.userId) !== String(decoded.id)) return false;
  if (String(session.organizationId) !== String(decoded.organizationId)) return false;
  if (session.authSessionVersion == null) return false;
  if (normalizeSessionVersion(session.authSessionVersion) !== normalizeSessionVersion(decoded.sv)) {
    return false;
  }
  if (normalizeSessionVersion(user.authSessionVersion) !== normalizeSessionVersion(decoded.sv)) {
    return false;
  }

  const payloadOrgId = sessionPayload.organization?._id;
  if (!payloadOrgId || String(payloadOrgId) !== String(decoded.organizationId)) return false;
  if (sessionPayload._id != null && String(sessionPayload._id) !== String(decoded.id)) return false;

  return true;
}

/**
 * Atomically consume a code. A second caller gets ok: false and no new session.
 */
async function redeemGoogleLoginExchange(rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return { ok: false };

  const deleted = await GoogleLoginExchange.findOneAndDelete({
    codeHash: hashToken(code),
    expiresAt: { $gt: new Date() }
  });
  if (!deleted?.sessionPayload) return { ok: false };

  const valid = await assertStoredSession(deleted.sessionPayload);
  if (!valid) return { ok: false };
  return { ok: true, sessionPayload: deleted.sessionPayload };
}

module.exports = {
  GOOGLE_EXCHANGE_TTL_MS,
  issueGoogleLoginExchange,
  redeemGoogleLoginExchange,
  assertStoredSession
};
