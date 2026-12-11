'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const util = require('util');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Organization = require('../models/Organization');
const User = require('../models/User');
const UserSession = require('../models/UserSession');
const GoogleLoginExchange = require('../models/GoogleLoginExchange');
const { hashToken } = require('../utils/userAuthTokens');
const {
  issueGoogleLoginExchange,
  redeemGoogleLoginExchange
} = require('../services/googleLoginExchangeService');

const JWT_SECRET = 'google-exchange-test-secret';
let mongoServer;
let previousJwtSecret;

describe('googleLoginExchangeService', () => {
  before(async () => {
    previousJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = JWT_SECRET;
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await GoogleLoginExchange.syncIndexes();
  });

  after(async () => {
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  });

  beforeEach(async () => {
    await Promise.all([
      GoogleLoginExchange.deleteMany({}),
      UserSession.deleteMany({}),
      User.deleteMany({}),
      Organization.deleteMany({})
    ]);
  });

  async function admitFixture(overrides = {}) {
    const authSessionVersion = overrides.authSessionVersion ?? 1;
    const sessionVersion = overrides.sessionVersion ?? authSessionVersion;
    const tokenVersion = overrides.tokenVersion ?? authSessionVersion;
    const org = await Organization.create({
      name: `Exchange ${crypto.randomUUID()}`,
      isTenant: true
    });
    const user = await User.create({
      organizationId: org._id,
      username: `user-${crypto.randomUUID()}`,
      email: `${crypto.randomUUID()}@example.com`,
      password: 'test-password-not-used',
      status: 'active',
      authSessionVersion
    });
    const jti = crypto.randomUUID();
    const sessionOrgId = overrides.sessionOrgId || org._id;
    const sessionUserId = overrides.sessionUserId || user._id;
    await UserSession.create({
      organizationId: sessionOrgId,
      userId: sessionUserId,
      sessionId: jti,
      authSessionVersion: sessionVersion,
      revokedAt: overrides.revokedAt || null
    });
    const token = jwt.sign(
      {
        id: String(user._id),
        organizationId: String(org._id),
        jti,
        sv: tokenVersion
      },
      JWT_SECRET,
      { expiresIn: '1h' }
    );
    const sessionPayload = {
      _id: String(user._id),
      email: user.email,
      token,
      organization: { _id: String(org._id), name: org.name },
      authMethod: 'google',
      portals: [],
      requiresPortalSelection: false
    };
    return { org, user, jti, sessionPayload };
  }

  it('uses the master connection and a cleanup-only TTL index', async () => {
    assert.equal(util.types.isProxy(GoogleLoginExchange), false);
    assert.equal(GoogleLoginExchange.__isTenantProxy, undefined);
    assert.equal(GoogleLoginExchange.db, mongoose.connection);
    const indexes = await GoogleLoginExchange.collection.indexes();
    const ttl = indexes.find((index) => index.key && index.key.expiresAt === 1);
    assert.equal(ttl.expireAfterSeconds, 0);
    const unique = indexes.find((index) => index.key && index.key.codeHash === 1);
    assert.equal(unique.unique, true);
  });

  it('stores a hash and redeems the existing session once', async () => {
    const { jti, sessionPayload } = await admitFixture();
    const before = await UserSession.countDocuments({ sessionId: jti });
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const stored = await GoogleLoginExchange.findOne({ codeHash: hashToken(issued.rawCode) }).lean();
    assert.ok(stored);
    assert.notEqual(stored.codeHash, issued.rawCode);
    assert.equal(JSON.stringify(stored).includes(issued.rawCode), false);

    const first = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(first.ok, true);
    assert.equal(first.sessionPayload.token, sessionPayload.token);
    assert.equal(String(first.sessionPayload._id), String(sessionPayload._id));
    assert.equal(String(first.sessionPayload.organization._id), String(sessionPayload.organization._id));
    assert.equal(first.sessionPayload.authMethod, 'google');
    assert.equal(await GoogleLoginExchange.countDocuments({}), 0);
    assert.equal(await UserSession.countDocuments({ sessionId: jti }), before);

    const second = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(second.ok, false);
    assert.equal(await UserSession.countDocuments({ sessionId: jti }), before);
  });

  it('lets exactly one of two concurrent redemptions succeed', async () => {
    const { jti, sessionPayload } = await admitFixture();
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const [left, right] = await Promise.all([
      redeemGoogleLoginExchange(issued.rawCode),
      redeemGoogleLoginExchange(issued.rawCode)
    ]);
    const successes = [left, right].filter((result) => result.ok);
    assert.equal(successes.length, 1);
    assert.equal([left, right].filter((result) => !result.ok).length, 1);
    assert.equal(successes[0].sessionPayload.token, sessionPayload.token);
    assert.equal(await UserSession.countDocuments({ sessionId: jti }), 1);
    assert.equal(await GoogleLoginExchange.countDocuments({}), 0);
  });

  it('rejects an expired code without deleting it via the TTL index', async () => {
    const { sessionPayload } = await admitFixture();
    const issued = await issueGoogleLoginExchange(sessionPayload);
    await GoogleLoginExchange.updateOne(
      { codeHash: hashToken(issued.rawCode) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    const result = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(result.ok, false);
    assert.equal(await GoogleLoginExchange.countDocuments({ codeHash: hashToken(issued.rawCode) }), 1);
  });

  it('rejects an unknown code', async () => {
    const result = await redeemGoogleLoginExchange('not-a-real-code');
    assert.equal(result.ok, false);
    assert.equal(result.sessionPayload, undefined);
  });

  it('rejects a revoked session and does not admit another', async () => {
    const { jti, sessionPayload } = await admitFixture({ revokedAt: new Date() });
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const result = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(result.ok, false);
    assert.equal(await UserSession.countDocuments({ sessionId: jti }), 1);
    const again = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(again.ok, false);
  });

  it('rejects a token whose session version does not match the user', async () => {
    const { sessionPayload } = await admitFixture({
      authSessionVersion: 3,
      sessionVersion: 3,
      tokenVersion: 1
    });
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const result = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(result.ok, false);
  });

  it('rejects a session row whose version does not match the token', async () => {
    const { sessionPayload } = await admitFixture({
      authSessionVersion: 1,
      sessionVersion: 4,
      tokenVersion: 1
    });
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const result = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(result.ok, false);
  });

  it('rejects a session row for a different user', async () => {
    const { sessionPayload } = await admitFixture({
      sessionUserId: new mongoose.Types.ObjectId()
    });
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const result = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(result.ok, false);
    assert.equal(await UserSession.countDocuments({}), 1);
  });

  it('rejects a session row for a different organization', async () => {
    const { sessionPayload } = await admitFixture({
      sessionOrgId: new mongoose.Types.ObjectId()
    });
    const issued = await issueGoogleLoginExchange(sessionPayload);
    const result = await redeemGoogleLoginExchange(issued.rawCode);
    assert.equal(result.ok, false);
  });
});
