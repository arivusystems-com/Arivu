/**
 * Public RSVP page. GET only displays; a response is recorded by POST,
 * so mail scanners that open links cannot answer for the guest.
 */
const express = require('express');
const { publicMarketingPreferenceLimiter } = require('../middleware/rateLimitMiddleware');
const { verifyRsvpToken } = require('../utils/eventRsvpToken');
const { escapeHtml, formatWhen, buildEmailShell } = require('../utils/appointmentEmailUtils');
const rsvpService = require('../services/eventRsvpService');
const Organization = require('../models/Organization');
const dbConnectionManager = require('../utils/databaseConnectionManager');
const { runWithTenantContext } = require('../utils/tenantContext');

const LABELS = { accepted: 'Accept', tentative: 'Maybe', declined: 'Decline' };
const DONE = { accepted: 'You accepted.', tentative: 'You answered maybe.', declined: 'You declined.' };
const INVALID = 'This invitation link is invalid or has expired.';

async function inTenant(organizationId, fn) {
  const organization = await Organization.findById(organizationId).select('database').lean();
  if (!organization) return null;
  const { name, initialized } = organization.database || {};
  if (!name || !initialized) return runWithTenantContext({ organizationId: organization._id }, fn);
  const connection = await dbConnectionManager.getOrganizationConnection(name);
  if (connection.readyState !== 1 && connection.asPromise) await connection.asPromise();
  return runWithTenantContext({ organizationId: organization._id, connection, databaseName: name }, fn);
}

function page(res, status, title, bodyHtml) {
  res.status(status)
    .set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    .type('html')
    .send(buildEmailShell({ title, bodyHtml }));
}

const paragraph = (text) => `<p style="margin:0 0 12px;color:#3f3f46;">${escapeHtml(text)}</p>`;

function invitationBody({ event, participant, open }) {
  const { dateLine, timeLine } = formatWhen(
    event.startDateTime, event.endDateTime, event.recurrenceRule?.timezone || 'UTC'
  );
  const when = paragraph(`${dateLine}, ${timeLine}`) + paragraph(`Responding as ${participant.email}`);
  if (!open) return when + paragraph('This meeting is no longer open for responses.');
  const buttons = rsvpService.RESPONSES.map((value) =>
    `<button type="submit" name="response" value="${value}" style="margin:0 8px 8px 0;padding:8px 16px;">${LABELS[value]}</button>`
  ).join('');
  return when
    + (DONE[participant.rsvp] ? paragraph(`${DONE[participant.rsvp]} You can change your answer.`) : '')
    + `<form method="post">${buttons}</form>`;
}

async function handle(req, res) {
  try {
    const claims = verifyRsvpToken(req.params.token);
    if (!claims) return page(res, 404, 'Invitation', paragraph(INVALID));
    const invitation = await inTenant(claims.organizationId, async () => {
      const found = await rsvpService.findInvitation(claims);
      if (found?.open && req.method === 'POST') {
        await rsvpService.recordResponse(found, String(req.body?.response || ''));
      }
      return found;
    });
    if (!invitation) return page(res, 404, 'Invitation', paragraph(INVALID));
    return page(res, 200, invitation.event.eventName || 'Meeting', invitationBody(invitation));
  } catch (err) {
    console.error('[eventRsvp]', err.message);
    return page(res, 500, 'Invitation', paragraph('Something went wrong. Please try again.'));
  }
}

const router = express.Router();
router.get('/:token', publicMarketingPreferenceLimiter, handle);
router.post('/:token', publicMarketingPreferenceLimiter, express.urlencoded({ extended: false }), handle);

module.exports = router;
