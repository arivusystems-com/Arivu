'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  applyIncomingMappings,
  applyOutgoingMappings,
  assertOutboundUrl,
  ipAllowed,
  sanitizeFieldMappings,
  signaturesMatch,
  signPayload,
  integrationAllowsWebhooks
} = require('../crmWebhookUtils');

describe('crmWebhookUtils', () => {
  it('maps inbound payload fields', () => {
    const mapped = applyIncomingMappings(
      { email: 'a@example.com', first_name: 'Ada' },
      [
        { source: 'email', target: 'email' },
        { source: 'first_name', target: 'firstName' }
      ]
    );
    assert.deepEqual(mapped, { email: 'a@example.com', firstName: 'Ada' });
  });

  it('rejects private outbound URLs', () => {
    assert.throws(() => assertOutboundUrl('http://127.0.0.1/hook'), /not allowed/);
    assert.equal(assertOutboundUrl('https://example.com/hook').hostname, 'example.com');
  });

  it('honors IP allowlists and mapping sanitization', () => {
    assert.equal(ipAllowed(['1.1.1.1'], '1.1.1.1'), true);
    assert.equal(ipAllowed(['1.1.1.1'], '8.8.8.8'), false);
    assert.deepEqual(
      sanitizeFieldMappings([{ source: 'email', target: 'email' }, { source: 'x', target: 'bad-key' }]),
      [{ source: 'email', target: 'email' }]
    );
    assert.equal(applyOutgoingMappings({ _id: '1', email: 'a@example.com' }, []).email, 'a@example.com');
  });

  it('compares signatures safely and honors the integration switch', () => {
    const raw = Buffer.from('{"email":"a@example.com"}');
    const sig = signPayload('whsec_test', raw);
    assert.equal(signaturesMatch(sig, sig), true);
    assert.equal(signaturesMatch(sig, 'deadbeef'), false);
    assert.equal(integrationAllowsWebhooks({}), true);
    assert.equal(integrationAllowsWebhooks({ integrations: { webhooks: { enabled: false } } }), false);
  });
});
