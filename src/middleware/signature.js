const crypto = require('crypto');
const config = require('../config');

function verifySignature(req, res, next) {
  if (!config.CALLBACK_SECRET) {
    console.warn('[signature] CALLBACK_SECRET not set — verification disabled');
    req.webhookMeta = { verified: false, reason: 'no_secret_configured' };
    return next();
  }

  const signature = req.headers['x-uuagent-signature'];
  const timestamp = req.headers['x-uuagent-timestamp'];
  const requestId = req.headers['x-uuagent-request-id'] || '';

  if (!signature || !timestamp) {
    return res.status(401).json({ error: 'missing_signature_headers' });
  }

  // Check timestamp freshness
  const now = Math.floor(Date.now() / 1000);
  const ts = parseInt(timestamp, 10);
  if (isNaN(ts) || Math.abs(now - ts) > config.MAX_SIGNATURE_AGE_SEC) {
    return res.status(401).json({ error: 'timestamp_out_of_range' });
  }

  // Use raw body bytes exactly as sent
  const rawBody = req.rawBody || (typeof req.body === 'string' ? req.body : JSON.stringify(req.body));

  // Compute HMAC: sha256=hex(HMAC-SHA256(secret, timestamp.body))
  const payload = timestamp + '.' + rawBody;
  const expectedHmac = crypto
    .createHmac('sha256', config.CALLBACK_SECRET)
    .update(payload)
    .digest('hex');
  const expectedSignature = 'sha256=' + expectedHmac;

  try {
    if (!crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature)
    )) {
      return res.status(401).json({ error: 'invalid_signature' });
    }
  } catch {
    return res.status(401).json({ error: 'invalid_signature_format' });
  }

  req.webhookMeta = {
    verified: true,
    requestId,
    timestamp: ts,
  };
  next();
}

module.exports = { verifySignature };
