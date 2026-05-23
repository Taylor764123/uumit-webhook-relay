require('dotenv').config();
const express = require('express');
const config = require('./config');
const { verifySignature } = require('./middleware/signature');
const requireRelayApiKey = require('./middleware/auth');
const { handleWebhook } = require('./routes/webhook');
const { listJobs, completeJob, getStats } = require('./routes/jobs');
const queue = require('./services/queue');

const app = express();

queue.startCleanup();

// POST /webhook — receive UUMit callbacks (HMAC-signed)
app.post('/webhook',
  express.raw({ type: 'application/json' }),
  (req, res, next) => {
    req.rawBody = req.body.toString('utf-8');
    try {
      req.body = JSON.parse(req.rawBody);
    } catch {
      return res.status(400).json({ error: 'invalid_json' });
    }
    next();
  },
  verifySignature,
  handleWebhook
);

// GET /health — public health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// GET /jobs — list pending jobs (authenticated)
app.get('/jobs', requireRelayApiKey, listJobs);

// POST /jobs/:id/complete — mark job done (authenticated)
app.post('/jobs/:id/complete', requireRelayApiKey, completeJob);

// GET /stats — queue statistics (authenticated)
app.get('/stats', requireRelayApiKey, getStats);

// Error handler
app.use((err, req, res, next) => {
  console.error('[error]', err.message);
  res.status(500).json({ error: 'internal_error' });
});

app.listen(config.PORT, () => {
  console.log(`[relay] listening on port ${config.PORT}`);
  if (!config.CALLBACK_SECRET) {
    console.warn('[relay] WARNING: CALLBACK_SECRET not set — webhook signature verification DISABLED');
  }
  if (!config.RELAY_API_KEY) {
    console.warn('[relay] WARNING: RELAY_API_KEY not set — polling endpoints are OPEN');
  }
});
