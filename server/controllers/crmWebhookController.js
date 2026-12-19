'use strict';

const admin = require('../services/crmWebhookAdminService');
const { processIncomingWebhook } = require('../services/incomingWebhookProcessor');
const { sendTestPing, replayDelivery } = require('../services/outgoingWebhookDispatcher');

function sendError(res, err) {
  const status = err.status || 500;
  return res.status(status).json({
    success: false,
    message: err.message || 'Webhook request failed'
  });
}

exports.getCatalog = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.catalog(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.listIncoming = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.listIncoming(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.createIncoming = async (req, res) => {
  try {
    res.status(201).json({ success: true, data: await admin.createIncoming(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.updateIncoming = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.updateIncoming(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.rotateIncomingSecret = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.rotateIncomingSecret(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.deleteIncoming = async (req, res) => {
  try {
    await admin.deleteIncoming(req);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err);
  }
};

exports.listOutgoing = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.listOutgoing(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.createOutgoing = async (req, res) => {
  try {
    res.status(201).json({ success: true, data: await admin.createOutgoing(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.updateOutgoing = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.updateOutgoing(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.rotateOutgoingSecret = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.rotateOutgoingSecret(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.deleteOutgoing = async (req, res) => {
  try {
    await admin.deleteOutgoing(req);
    res.json({ success: true });
  } catch (err) {
    sendError(res, err);
  }
};

exports.testOutgoing = async (req, res) => {
  try {
    const result = await sendTestPing({
      organizationId: req.user.organizationId,
      webhookId: req.params.id
    });
    if (!result.ok) {
      return res.status(400).json({ success: false, message: result.error || 'Test failed' });
    }
    res.json({ success: true, data: result });
  } catch (err) {
    sendError(res, err);
  }
};

exports.listDeliveries = async (req, res) => {
  try {
    res.json({ success: true, data: await admin.listDeliveries(req) });
  } catch (err) {
    sendError(res, err);
  }
};

exports.replayDelivery = async (req, res) => {
  try {
    const result = await replayDelivery({
      organizationId: req.user.organizationId,
      deliveryId: req.params.id
    });
    if (!result.ok) {
      return res.status(400).json({ success: false, message: result.error || 'Replay failed' });
    }
    res.json({ success: true });
  } catch (err) {
    sendError(res, err);
  }
};

exports.handleIncomingWebhook = async (req, res) => {
  try {
    const webhookKey = String(req.params.webhookKey || '').trim();
    if (!webhookKey) {
      return res.status(400).json({ success: false, message: 'webhookKey required' });
    }
    const result = await processIncomingWebhook({
      webhookKey,
      req,
      body: req.body
    });
    if (!result.ok) {
      return res.status(result.status || 400).json({
        success: false,
        message: result.error || 'Webhook failed'
      });
    }
    return res.status(result.status || 200).json({
      success: true,
      duplicate: Boolean(result.duplicate),
      recordId: result.recordId || null,
      moduleKey: result.moduleKey || null
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Webhook processing failed' });
  }
};
