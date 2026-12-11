'use strict';

/**
 * One-time Google login exchange codes — platform/master only.
 *
 * The OAuth callback admits the UserSession, then stores the login payload
 * here under a hash of a short-lived code. Redeem deletes the row. The TTL
 * index only removes leftovers; redeem always filters on expiresAt.
 *
 * Must NOT be tenant-proxied. Login runs before tenant context exists.
 * @see server/models/UserSession.js
 */

const mongoose = require('mongoose');

const { Schema } = mongoose;

const GoogleLoginExchangeSchema = new Schema(
  {
    codeHash: {
      type: String,
      required: true
    },
    expiresAt: {
      type: Date,
      required: true
    },
    sessionPayload: {
      type: Schema.Types.Mixed,
      required: true
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: false }
);

GoogleLoginExchangeSchema.index({ codeHash: 1 }, { unique: true });
GoogleLoginExchangeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Always the master mongoose connection (not wrapTenantModel).
module.exports = mongoose.model('GoogleLoginExchange', GoogleLoginExchangeSchema);
