const queue = require('../services/queue');

function handleWebhook(req, res) {
  const payload = req.body;
  const meta = req.webhookMeta || {};

  if (!payload || typeof payload !== 'object') {
    return res.status(400).json({ error: 'invalid_payload' });
  }

  const { id, type, duplicate } = queue.enqueue(payload, meta);

  if (duplicate) {
    return res.status(200).json({
      received: true,
      job_id: id,
      type,
      duplicate: true,
    });
  }

  console.log(`[webhook] enqueued job=${id} type=${type}` +
    (payload.event_type ? ` event=${payload.event_type}` : '') +
    (meta.requestId ? ` req=${meta.requestId}` : ''));

  res.status(200).json({
    received: true,
    job_id: id,
    type,
  });
}

module.exports = { handleWebhook };
