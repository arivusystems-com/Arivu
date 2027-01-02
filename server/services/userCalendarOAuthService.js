'use strict';

const jwt = require('jsonwebtoken');
const UserCalendarConnection = require('../models/UserCalendarConnection');
const CommunicationConfig = require('../models/CommunicationConfig');
const { getGmailOAuthAppCredentialsForServer } = require('../platform/communication/config/communicationConfigService');
const { encryptTenantSecret, decryptTenantSecret } = require('../utils/tenantSecretCrypto');
const { loadGoogleapis } = require('../utils/loadGoogleapis');

const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/userinfo.email'
];

const GOOGLE_EVENTS_SCOPE = CALENDAR_SCOPES[0];
const GOOGLE_SCOPE_MISSING_MESSAGE =
  'Google Calendar access was not granted. Reconnect Google Calendar and allow all requested calendar permissions.';

/** Google's consent screen lets users untick individual scopes; tokens are still issued. */
function hasGoogleEventsScope(grantedScope) {
  return String(grantedScope || '').split(/\s+/).includes(GOOGLE_EVENTS_SCOPE);
}

/** Replace Google's raw 403 for under-scoped (existing) connections with an actionable message. */
function googleCalendarErrorMessage(err) {
  const message = String(err?.message || '');
  // Refresh token expired, revoked, or issued to a different OAuth client.
  if (/invalid_grant/i.test(message)) {
    return 'Google Calendar connection has expired or was revoked. Reconnect Google Calendar.';
  }
  return /insufficient (authentication scopes|permission)/i.test(message)
    ? GOOGLE_SCOPE_MISSING_MESSAGE
    : message;
}

const MICROSOFT_SCOPES = [
  'offline_access',
  'User.Read',
  'Calendars.Read',
  'Calendars.ReadWrite',
  'OnlineMeetings.ReadWrite'
];

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';

function oauthClientBaseUrl() {
  const { resolveClientUrl } = require('../utils/clientUrl');
  return resolveClientUrl();
}

async function getCalendarProviderDoc(organizationId) {
  if (!organizationId) return {};
  const doc = await CommunicationConfig.findOne({ organizationId })
    .select('calendarProviders')
    .lean();
  return doc?.calendarProviders || {};
}

function defaultCalendarRedirectUri(provider) {
  const origin = resolveMicrosoftOAuthOrigin();
  return `${origin}/api/user/calendar-connections/${provider}/callback`;
}

async function getGoogleOAuthClient(organizationId) {
  const providers = await getCalendarProviderDoc(organizationId);
  const g = providers.google || {};
  const dbClientId = String(g.clientId || '').trim();
  const dbSecret = g.clientSecretEnc ? decryptTenantSecret(g.clientSecretEnc) : '';
  const dbRedirect = String(g.redirectUri || '').trim();

  let creds;
  if (dbClientId && dbSecret) {
    creds = {
      clientId: dbClientId,
      clientSecret: dbSecret,
      redirectUri: dbRedirect || defaultCalendarRedirectUri('google')
    };
  } else {
    creds = await getGmailOAuthAppCredentialsForServer(organizationId);
    if (creds.error) return { error: creds.error };
  }
  let google;
  try {
    google = loadGoogleapis().google;
  } catch (err) {
    return { error: err.message };
  }
  const oauth2Client = new google.auth.OAuth2(creds.clientId, creds.clientSecret, creds.redirectUri);
  return { google, oauth2Client, redirectUri: creds.redirectUri };
}

function googleUserCalendarRedirectUri(apiRedirectUri) {
  try {
    const u = new URL(apiRedirectUri);
    return `${u.origin}/api/user/calendar-connections/google/callback`;
  } catch {
    return '';
  }
}

function resolveMicrosoftOAuthOrigin() {
  const explicit = String(process.env.MICROSOFT_CALENDAR_REDIRECT_URI || '').trim();
  if (explicit) {
    try {
      return new URL(explicit).origin;
    } catch {
      /* fall through */
    }
  }
  const gmailRedirect = String(process.env.GOOGLE_GMAIL_REDIRECT_URI || '').trim();
  if (gmailRedirect) {
    try {
      return new URL(gmailRedirect).origin;
    } catch {
      /* fall through */
    }
  }
  const apiPublic = String(process.env.API_PUBLIC_URL || '').trim().replace(/\/$/, '');
  if (apiPublic) return apiPublic;
  return 'http://localhost:3000';
}

function microsoftUserCalendarRedirectUri() {
  return `${resolveMicrosoftOAuthOrigin()}/api/user/calendar-connections/microsoft/callback`;
}

async function getMicrosoftOAuthConfig(organizationId) {
  const providers = await getCalendarProviderDoc(organizationId);
  const m = providers.microsoft || {};
  const dbSecret = m.clientSecretEnc ? decryptTenantSecret(m.clientSecretEnc) : '';
  const clientId = String(m.clientId || process.env.MICROSOFT_CALENDAR_CLIENT_ID || '').trim();
  const clientSecret = String(dbSecret || process.env.MICROSOFT_CALENDAR_CLIENT_SECRET || '').trim();
  const tenantId = String(m.tenantId || process.env.MICROSOFT_CALENDAR_TENANT_ID || 'common').trim() || 'common';
  const redirectUri = String(m.redirectUri || '').trim() || microsoftUserCalendarRedirectUri();
  if (!clientId || !clientSecret) {
    return {
      error:
        'Microsoft 365 Calendar is not configured. Configure it in Calendar Sync settings.'
    };
  }
  return { clientId, clientSecret, tenantId, redirectUri };
}

async function isMicrosoftCalendarConfigured(organizationId) {
  return !(await getMicrosoftOAuthConfig(organizationId)).error;
}

function zoomUserCalendarRedirectUri() {
  const explicit = String(process.env.ZOOM_REDIRECT_URI || '').trim();
  if (explicit) return explicit;
  return `${resolveMicrosoftOAuthOrigin()}/api/user/calendar-connections/zoom/callback`;
}

async function getZoomOAuthConfig(organizationId) {
  const providers = await getCalendarProviderDoc(organizationId);
  const z = providers.zoom || {};
  const dbSecret = z.clientSecretEnc ? decryptTenantSecret(z.clientSecretEnc) : '';
  const clientId = String(z.clientId || process.env.ZOOM_CLIENT_ID || '').trim();
  const clientSecret = String(dbSecret || process.env.ZOOM_CLIENT_SECRET || '').trim();
  const redirectUri = String(z.redirectUri || '').trim() || zoomUserCalendarRedirectUri();
  if (!clientId || !clientSecret) {
    return {
      error:
        'Zoom is not configured. Configure it in Calendar Sync settings.'
    };
  }
  return { clientId, clientSecret, redirectUri };
}

async function isZoomConfigured(organizationId) {
  return !(await getZoomOAuthConfig(organizationId)).error;
}

async function saveCalendarProviderConfig(organizationId, provider, input = {}) {
  const p = String(provider || '').toLowerCase();
  if (p !== 'google' && p !== 'microsoft' && p !== 'zoom') {
    throw new Error('Unsupported provider');
  }
  const existingDoc = await CommunicationConfig.findOne({ organizationId })
    .select(`calendarProviders.${p}`)
    .lean();
  const prev = existingDoc?.calendarProviders?.[p] || {};

  const clientId = input.clientId !== undefined ? String(input.clientId || '').trim() : String(prev.clientId || '');
  const redirectUri =
    input.redirectUri !== undefined ? String(input.redirectUri || '').trim() : String(prev.redirectUri || '');
  let clientSecretEnc = prev.clientSecretEnc || '';
  if (input.clearClientSecret === true) {
    clientSecretEnc = '';
  } else if (typeof input.clientSecret === 'string' && input.clientSecret.trim() !== '') {
    clientSecretEnc = encryptTenantSecret(input.clientSecret.trim());
  }

  const next = { clientId, clientSecretEnc, redirectUri };
  if (p === 'microsoft') {
    next.tenantId =
      input.tenantId !== undefined ? String(input.tenantId || '').trim() : String(prev.tenantId || '');
  }

  await CommunicationConfig.findOneAndUpdate(
    { organizationId },
    { $set: { [`calendarProviders.${p}`]: next } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return {
    clientId: next.clientId,
    redirectUri: next.redirectUri,
    ...(p === 'microsoft' ? { tenantId: next.tenantId } : {}),
    hasClientSecret: Boolean(next.clientSecretEnc),
    defaultRedirectUri: defaultCalendarRedirectUri(p)
  };
}

async function buildGoogleAuthorizeUrl({ userId, organizationId }) {
  const r = await getGoogleOAuthClient(organizationId);
  if (r.error) return { error: r.error };
  const { oauth2Client, redirectUri: gmailRedirect } = r;
  const redirectUri = googleUserCalendarRedirectUri(gmailRedirect);
  if (!redirectUri) return { error: 'Google OAuth redirect URI is not configured.' };
  oauth2Client.redirectUri = redirectUri;

  if (!process.env.JWT_SECRET) {
    return { error: 'JWT_SECRET is required for OAuth state signing.' };
  }

  const state = jwt.sign(
    { uid: String(userId), oid: String(organizationId), provider: 'google', flow: 'user_calendar' },
    process.env.JWT_SECRET,
    { expiresIn: '10m' }
  );

  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: CALENDAR_SCOPES,
    state
  });
  return { url, redirectUri };
}

async function completeGoogleOAuthCallback({ code, state }) {
  let payload;
  try {
    payload = jwt.verify(String(state || ''), process.env.JWT_SECRET);
  } catch {
    return { ok: false, error: 'Invalid or expired OAuth state' };
  }

  const userId = payload.uid;
  const organizationId = payload.oid;
  if (!userId || !organizationId || payload.flow !== 'user_calendar') {
    return { ok: false, error: 'OAuth state missing context' };
  }

  const r = await getGoogleOAuthClient(organizationId);
  if (r.error) return { ok: false, error: r.error };
  const { google, oauth2Client, redirectUri: gmailRedirect } = r;
  oauth2Client.redirectUri = googleUserCalendarRedirectUri(gmailRedirect);

  const { tokens } = await oauth2Client.getToken(String(code || ''));
  if (!tokens?.refresh_token) {
    return {
      ok: false,
      error:
        'No refresh token returned. Disconnect the app in Google account settings and try again.'
    };
  }

  if (!hasGoogleEventsScope(tokens.scope)) {
    return { ok: false, error: GOOGLE_SCOPE_MISSING_MESSAGE };
  }

  oauth2Client.setCredentials(tokens);

  let accountEmail = '';
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data: profile } = await oauth2.userinfo.get();
    accountEmail = String(profile.email || '').toLowerCase().trim();
  } catch (err) {
    return { ok: false, error: `Google Calendar connection failed: ${err.message}` };
  }

  const connection = await UserCalendarConnection.findOneAndUpdate(
    { organizationId, userId, provider: 'google' },
    {
      $set: {
        encryptedRefreshToken: encryptTenantSecret(tokens.refresh_token),
        accountEmail,
        connectedAt: new Date()
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  // Near real-time Google → Arivu: register watch + initial pull (non-blocking for redirect)
  setImmediate(() => {
    const {
      ensureGoogleInboundForConnection
    } = require('./userCalendarInboundSyncService');
    ensureGoogleInboundForConnection(connection).catch((err) => {
      console.warn('[userCalendar] inbound bootstrap failed:', err.message);
    });
  });

  return { ok: true, accountEmail, provider: 'google' };
}

async function buildMicrosoftAuthorizeUrl({ userId, organizationId }) {
  const creds = await getMicrosoftOAuthConfig(organizationId);
  if (creds.error) return { error: creds.error };
  if (!process.env.JWT_SECRET) {
    return { error: 'JWT_SECRET is required for OAuth state signing.' };
  }

  const redirectUri = creds.redirectUri || microsoftUserCalendarRedirectUri();
  const state = jwt.sign(
    { uid: String(userId), oid: String(organizationId), provider: 'microsoft', flow: 'user_calendar' },
    process.env.JWT_SECRET,
    { expiresIn: '10m' }
  );

  const params = new URLSearchParams({
    client_id: creds.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: MICROSOFT_SCOPES.join(' '),
    state,
    prompt: 'consent'
  });

  return {
    url: `https://login.microsoftonline.com/${encodeURIComponent(creds.tenantId)}/oauth2/v2.0/authorize?${params.toString()}`,
    redirectUri
  };
}

async function exchangeMicrosoftCode(code, organizationId) {
  const creds = await getMicrosoftOAuthConfig(organizationId);
  if (creds.error) return { error: creds.error };

  const body = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    code: String(code || ''),
    redirect_uri: creds.redirectUri || microsoftUserCalendarRedirectUri(),
    grant_type: 'authorization_code',
    scope: MICROSOFT_SCOPES.join(' ')
  });

  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(creds.tenantId)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { error: data.error_description || data.error || `Token exchange failed (${res.status})` };
  }
  if (!data.refresh_token) {
    return {
      error:
        'No refresh token returned. Disconnect the app in your Microsoft account and connect again with consent.'
    };
  }
  return { tokens: data };
}

async function graphRequest(accessToken, path, options = {}) {
  const res = await fetch(`${GRAPH_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || `Graph API ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function completeMicrosoftOAuthCallback({ code, state }) {
  let payload;
  try {
    payload = jwt.verify(String(state || ''), process.env.JWT_SECRET);
  } catch {
    return { ok: false, error: 'Invalid or expired OAuth state' };
  }

  const userId = payload.uid;
  const organizationId = payload.oid;
  if (!userId || !organizationId || payload.flow !== 'user_calendar') {
    return { ok: false, error: 'OAuth state missing context' };
  }

  const tokenResult = await exchangeMicrosoftCode(code, organizationId);
  if (tokenResult.error) return { ok: false, error: tokenResult.error };

  let accountEmail = '';
  try {
    const profile = await graphRequest(
      tokenResult.tokens.access_token,
      '/me?$select=mail,userPrincipalName'
    );
    accountEmail = String(profile.mail || profile.userPrincipalName || '')
      .toLowerCase()
      .trim();
  } catch (err) {
    return { ok: false, error: `Microsoft connection failed: ${err.message}` };
  }

  await UserCalendarConnection.findOneAndUpdate(
    { organizationId, userId, provider: 'microsoft' },
    {
      $set: {
        encryptedRefreshToken: encryptTenantSecret(tokenResult.tokens.refresh_token),
        accountEmail,
        connectedAt: new Date()
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return { ok: true, accountEmail, provider: 'microsoft' };
}

async function buildZoomAuthorizeUrl({ userId, organizationId }) {
  const creds = await getZoomOAuthConfig(organizationId);
  if (creds.error) return { error: creds.error };
  if (!process.env.JWT_SECRET) {
    return { error: 'JWT_SECRET is required for OAuth state signing.' };
  }

  const redirectUri = creds.redirectUri || zoomUserCalendarRedirectUri();
  const state = jwt.sign(
    { uid: String(userId), oid: String(organizationId), provider: 'zoom', flow: 'user_calendar' },
    process.env.JWT_SECRET,
    { expiresIn: '10m' }
  );

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    state
  });

  return {
    url: `https://zoom.us/oauth/authorize?${params.toString()}`,
    redirectUri
  };
}

async function exchangeZoomCode(code, organizationId) {
  const creds = await getZoomOAuthConfig(organizationId);
  if (creds.error) return { error: creds.error };

  const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(code || ''),
    redirect_uri: creds.redirectUri || zoomUserCalendarRedirectUri()
  });

  const res = await fetch('https://zoom.us/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { error: data.reason || data.error_description || data.error || `Token exchange failed (${res.status})` };
  }
  if (!data.refresh_token) {
    return { error: 'No refresh token returned from Zoom. Disconnect the app in Zoom and try again.' };
  }
  return { tokens: data };
}

async function completeZoomOAuthCallback({ code, state }) {
  let payload;
  try {
    payload = jwt.verify(String(state || ''), process.env.JWT_SECRET);
  } catch {
    return { ok: false, error: 'Invalid or expired OAuth state' };
  }

  const userId = payload.uid;
  const organizationId = payload.oid;
  if (!userId || !organizationId || payload.flow !== 'user_calendar') {
    return { ok: false, error: 'OAuth state missing context' };
  }

  const tokenResult = await exchangeZoomCode(code, organizationId);
  if (tokenResult.error) return { ok: false, error: tokenResult.error };

  let accountEmail = '';
  try {
    const profileRes = await fetch('https://api.zoom.us/v2/users/me', {
      headers: { Authorization: `Bearer ${tokenResult.tokens.access_token}` }
    });
    const profile = await profileRes.json().catch(() => ({}));
    if (profileRes.ok && profile.email) {
      accountEmail = String(profile.email).toLowerCase().trim();
    }
  } catch {
    /* email is informational; connection still succeeds */
  }

  await UserCalendarConnection.findOneAndUpdate(
    { organizationId, userId, provider: 'zoom' },
    {
      $set: {
        encryptedRefreshToken: encryptTenantSecret(tokenResult.tokens.refresh_token),
        accountEmail,
        connectedAt: new Date()
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return { ok: true, accountEmail, provider: 'zoom' };
}

async function disconnectProvider({ organizationId, userId, provider }) {
  if (provider === 'google') {
    try {
      const { teardownGoogleInboundForUser } = require('./userCalendarInboundSyncService');
      await teardownGoogleInboundForUser({ organizationId, userId });
    } catch (err) {
      console.warn('[userCalendar] teardown inbound failed:', err.message);
    }
  }

  await UserCalendarConnection.findOneAndUpdate(
    { organizationId, userId, provider },
    {
      $set: {
        encryptedRefreshToken: '',
        accountEmail: '',
        connectedAt: null,
        googleSyncToken: '',
        googleWatchChannelId: '',
        googleWatchResourceId: '',
        googleWatchExpiration: null,
        googleWebhookToken: '',
        inboundSyncLockUntil: null,
        lastInboundSyncAt: null,
        lastInboundSyncError: ''
      }
    }
  );
}

async function isGoogleCalendarConfigured(organizationId) {
  const providers = await getCalendarProviderDoc(organizationId);
  const g = providers.google || {};
  if (String(g.clientId || '').trim() && g.clientSecretEnc && decryptTenantSecret(g.clientSecretEnc)) {
    return true;
  }
  const r = await getGmailOAuthAppCredentialsForServer(organizationId);
  return !r.error;
}

async function listConnectionStatus({ organizationId, userId }) {
  const [rows, providers] = await Promise.all([
    UserCalendarConnection.find({ organizationId, userId }).lean(),
    getCalendarProviderDoc(organizationId)
  ]);
  const byProvider = Object.fromEntries(rows.map((r) => [r.provider, r]));

  const google = byProvider.google;
  const microsoft = byProvider.microsoft;
  const zoom = byProvider.zoom;
  const [googleAvailable, microsoftAvailable, zoomAvailable] = await Promise.all([
    isGoogleCalendarConfigured(organizationId),
    isMicrosoftCalendarConfigured(organizationId),
    isZoomConfigured(organizationId)
  ]);
  const gCfg = providers.google || {};
  const mCfg = providers.microsoft || {};
  const zCfg = providers.zoom || {};

  // Existing connections: bootstrap/renew inbound when needed (not on every list poll)
  if (google?.encryptedRefreshToken && String(google.encryptedRefreshToken).trim()) {
    const exp = google.googleWatchExpiration ? new Date(google.googleWatchExpiration).getTime() : 0;
    const lastSync = google.lastInboundSyncAt ? new Date(google.lastInboundSyncAt).getTime() : 0;
    const needsInbound =
      !google.googleSyncToken ||
      !google.googleWatchChannelId ||
      !exp ||
      exp < Date.now() + 24 * 60 * 60 * 1000 ||
      !lastSync ||
      Date.now() - lastSync > 5 * 60 * 1000;
    if (needsInbound) {
      const { ensureGoogleInboundForUser } = require('./userCalendarInboundSyncService');
      ensureGoogleInboundForUser({ organizationId, userId }).catch(() => {});
    }
  }

  return {
    connectors: [
      {
        id: 'google',
        provider: 'google',
        label: 'Google',
        available: googleAvailable,
        connected: !!(google?.encryptedRefreshToken && String(google.encryptedRefreshToken).trim()),
        accountEmail: google?.accountEmail || null,
        connectedAt: google?.connectedAt || null,
        config: {
          clientId: String(gCfg.clientId || '').trim(),
          redirectUri: String(gCfg.redirectUri || '').trim(),
          hasClientSecret: Boolean(gCfg.clientSecretEnc),
          defaultRedirectUri: defaultCalendarRedirectUri('google')
        }
      },
      {
        id: 'microsoft',
        provider: 'microsoft',
        label: 'Microsoft 365',
        available: microsoftAvailable,
        connected: !!(
          microsoft?.encryptedRefreshToken && String(microsoft.encryptedRefreshToken).trim()
        ),
        accountEmail: microsoft?.accountEmail || null,
        connectedAt: microsoft?.connectedAt || null,
        config: {
          clientId: String(mCfg.clientId || '').trim(),
          tenantId: String(mCfg.tenantId || '').trim(),
          redirectUri: String(mCfg.redirectUri || '').trim(),
          hasClientSecret: Boolean(mCfg.clientSecretEnc),
          defaultRedirectUri: defaultCalendarRedirectUri('microsoft')
        }
      },
      {
        id: 'zoom',
        provider: 'zoom',
        label: 'Zoom',
        available: zoomAvailable,
        comingSoon: false,
        connected: !!(zoom?.encryptedRefreshToken && String(zoom.encryptedRefreshToken).trim()),
        accountEmail: zoom?.accountEmail || null,
        connectedAt: zoom?.connectedAt || null,
        config: {
          clientId: String(zCfg.clientId || '').trim(),
          redirectUri: String(zCfg.redirectUri || '').trim(),
          hasClientSecret: Boolean(zCfg.clientSecretEnc),
          defaultRedirectUri: defaultCalendarRedirectUri('zoom')
        }
      },
      {
        id: 'jio_meet',
        provider: 'jio_meet',
        label: 'Jio Meet',
        available: false,
        comingSoon: true,
        connected: false,
        accountEmail: null,
        connectedAt: null
      }
    ]
  };
}

async function getConnection(organizationId, userId, provider) {
  return UserCalendarConnection.findOne({ organizationId, userId, provider });
}

async function getGoogleCalendarClient(connection) {
  const refreshToken = decryptTenantSecret(connection?.encryptedRefreshToken);
  if (!refreshToken) return { error: 'Google Calendar is not connected' };

  const r = await getGoogleOAuthClient(connection.organizationId);
  if (r.error) return { error: r.error };
  const { google, oauth2Client, redirectUri: gmailRedirect } = r;
  oauth2Client.redirectUri = googleUserCalendarRedirectUri(gmailRedirect);
  oauth2Client.setCredentials({ refresh_token: refreshToken });
  return {
    google,
    oauth2Client,
    calendar: google.calendar({ version: 'v3', auth: oauth2Client })
  };
}

async function refreshMicrosoftAccessToken(refreshToken, organizationId) {
  const creds = await getMicrosoftOAuthConfig(organizationId);
  if (creds.error) return { error: creds.error };

  const body = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    scope: MICROSOFT_SCOPES.join(' ')
  });

  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(creds.tenantId)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { error: data.error_description || data.error || `Token refresh failed (${res.status})` };
  }
  return { accessToken: data.access_token };
}

async function getMicrosoftAccessToken(connection) {
  const refreshToken = decryptTenantSecret(connection?.encryptedRefreshToken);
  if (!refreshToken) return { error: 'Microsoft Calendar is not connected' };
  return refreshMicrosoftAccessToken(refreshToken, connection?.organizationId);
}

async function getZoomAccessToken(connection) {
  const refreshToken = decryptTenantSecret(connection?.encryptedRefreshToken);
  if (!refreshToken) return { error: 'Zoom is not connected' };
  const creds = await getZoomOAuthConfig(connection?.organizationId);
  if (creds.error) return { error: creds.error };

  const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken
  });

  const res = await fetch('https://zoom.us/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { error: data.reason || data.error_description || data.error || `Token refresh failed (${res.status})` };
  }
  // Zoom rotates refresh tokens on every refresh; persist the new token.
  if (data.refresh_token && connection?._id) {
    try {
      await UserCalendarConnection.updateOne(
        { _id: connection._id },
        { $set: { encryptedRefreshToken: encryptTenantSecret(data.refresh_token) } }
      );
    } catch (err) {
      console.warn('[userCalendar] failed to persist rotated Zoom refresh token:', err.message);
    }
  }
  return { accessToken: data.access_token };
}

function redirectAfterOAuth({ provider, ok, error }) {
  const base = oauthClientBaseUrl();
  if (ok) {
    return `${base}/events?calendarSync=connected&provider=${encodeURIComponent(provider)}`;
  }
  const msg = encodeURIComponent(String(error || 'oauth_failed').slice(0, 800));
  return `${base}/events?calendarSync=error&provider=${encodeURIComponent(provider)}&message=${msg}`;
}

module.exports = {
  buildGoogleAuthorizeUrl,
  completeGoogleOAuthCallback,
  buildMicrosoftAuthorizeUrl,
  completeMicrosoftOAuthCallback,
  buildZoomAuthorizeUrl,
  completeZoomOAuthCallback,
  disconnectProvider,
  listConnectionStatus,
  getConnection,
  getGoogleCalendarClient,
  googleCalendarErrorMessage,
  getMicrosoftAccessToken,
  getZoomAccessToken,
  graphRequest,
  isGoogleCalendarConfigured,
  isMicrosoftCalendarConfigured,
  isZoomConfigured,
  saveCalendarProviderConfig,
  redirectAfterOAuth,
  oauthClientBaseUrl
};
