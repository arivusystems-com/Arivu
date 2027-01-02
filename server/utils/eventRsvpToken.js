'use strict';

/** Signed, expiring link token for a participant's accept/decline response. */
const crypto = require('crypto');
const { resolveClientUrl } = require('./clientUrl');

function getSecret() {
  const secret = process.env.EVENT_RSVP_TOKEN_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is required to sign RSVP links');
  return secret;
}

const sign = (encoded) =>
  crypto.createHmac('sha256', getSecret()).update(`event-rsvp:${encoded}`).digest('base64url');

function createRsvpToken({ organizationId, eventId, email, expiresAt }) {
  const encoded = Buffer.from(JSON.stringify({
    o: String(organizationId),
    v: String(eventId),
    e: String(email).trim().toLowerCase(),
    exp: new Date(expiresAt).getTime()
  })).toString('base64url');
  return `${encoded}.${sign(encoded)}`;
}

/** @returns {{ organizationId: string, eventId: string, email: string } | null} */
function verifyRsvpToken(token) {
  const [encoded, signature, extra] = String(token || '').split('.');
  if (!encoded || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(encoded));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  const body = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  if (!body.o || !body.v || !body.e || !(body.exp > Date.now())) return null;
  return { organizationId: body.o, eventId: body.v, email: body.e };
}

function buildRsvpUrl(token) {
  const base = String(process.env.API_PUBLIC_URL || '').trim().replace(/\/$/, '').replace(/\/api$/, '')
    || resolveClientUrl();
  return `${base}/api/public/event-rsvp/${token}`;
}

module.exports = { createRsvpToken, verifyRsvpToken, buildRsvpUrl };
