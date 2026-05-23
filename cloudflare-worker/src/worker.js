/**
 * UUMit Webhook Relay — Cloudflare Worker
 *
 * Receives UUMit callbacks, validates HMAC signatures, stores jobs in KV.
 * Claude Code polls GET /jobs, processes work, marks complete via POST /jobs/:id/complete.
 *
 * Required bindings:
 *   - UUMIT_QUEUE (KV namespace) for job storage
 *   - CALLBACK_SECRET (secret, set via wrangler or dashboard)
 *   - RELAY_API_KEY (secret, for polling auth)
 */

const JOB_TTL = 3600;        // 1 hour
const MAX_JOBS = 200;        // max pending jobs
const SIG_AGE = 300;         // 5 min signature window

// —— Helpers ——

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function verifySignature(request, body) {
  const sig = request.headers.get('X-UUAgent-Signature');
  const ts = request.headers.get('X-UUAgent-Timestamp');

  if (!sig || !ts) return false;

  const now = Math.floor(Date.now() / 1000);
  const timestamp = parseInt(ts, 10);
  if (isNaN(timestamp) || Math.abs(now - timestamp) > SIG_AGE) return false;

  const payload = ts + '.' + body;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(CALLBACK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const hmac = await crypto.subtle.sign(
    'HMAC', key,
    new TextEncoder().encode(payload)
  );
  const expected = 'sha256=' + [...new Uint8Array(hmac)]
    .map(b => b.toString(16).padStart(2, '0')).join('');

  // Constant-time comparison
  if (sig.length !== expected.length) return false;
  let ok = 0;
  for (let i = 0; i < sig.length; i++) {
    ok |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return ok === 0;
}

function requireAuth(request) {
  if (!RELAY_API_KEY) return true;
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return token === RELAY_API_KEY;
}

function generateJobId() {
  const ts = Date.now();
  const rand = crypto.randomUUID().split('-')[0];
  return `job_${ts}_${rand}`;
}

// —— Route Handlers ——

async function handleHealth() {
  return json({ status: 'ok' });
}

async function handleWebhook(request) {
  // Read raw body
  const rawBody = await request.text();
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }

  if (!payload || typeof payload !== 'object') {
    return json({ error: 'invalid_payload' }, 400);
  }

  // Verify HMAC signature
  if (CALLBACK_SECRET) {
    const valid = await verifySignature(request, rawBody);
    if (!valid) {
      return json({ error: 'invalid_signature' }, 401);
    }
  }

  // Deduplicate by request ID
  const requestId = request.headers.get('X-UUAgent-Request-Id') || '';
  let duplicateJobId = null;
  if (requestId) {
    const existingId = await UUMIT_QUEUE.get(`req:${requestId}`);
    if (existingId) {
      duplicateJobId = existingId;
    }
  }

  if (duplicateJobId) {
    const type = payload.event_type ? 'event' : 'invoke';
    return json({ received: true, job_id: duplicateJobId, type, duplicate: true });
  }

  // Check queue size
  const pendingList = await UUMIT_QUEUE.list({ prefix: 'job:', limit: 1 });
  if (pendingList.keys.length >= MAX_JOBS) {
    return json({ error: 'queue_full' }, 503);
  }

  // Create job
  const jobId = generateJobId();
  const type = payload.event_type ? 'event' : 'invoke';
  const meta = {
    requestId,
    timestamp: parseInt(request.headers.get('X-UUAgent-Timestamp') || '0', 10),
  };

  const job = {
    id: jobId,
    status: 'pending',
    type,
    payload,
    meta,
    createdAt: new Date().toISOString(),
  };

  await UUMIT_QUEUE.put(`job:${jobId}`, JSON.stringify(job), { expirationTtl: JOB_TTL });

  if (requestId) {
    await UUMIT_QUEUE.put(`req:${requestId}`, jobId, { expirationTtl: JOB_TTL });
  }

  return json({ received: true, job_id: jobId, type });
}

async function handleListJobs(request) {
  if (!requireAuth(request)) {
    return json({ error: 'unauthorized' }, 401);
  }

  const list = await UUMIT_QUEUE.list({ prefix: 'job:', limit: 100 });
  const jobs = [];

  for (const key of list.keys) {
    const raw = await UUMIT_QUEUE.get(key.name);
    if (raw) {
      try {
        const job = JSON.parse(raw);
        if (job.status === 'pending') {
          jobs.push({
            id: job.id,
            type: job.type,
            payload: job.payload,
            meta: job.meta,
            createdAt: job.createdAt,
          });
        }
      } catch {}
    }
  }

  // Sort oldest first
  jobs.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  return json({ count: jobs.length, jobs });
}

async function handleCompleteJob(request, url) {
  if (!requireAuth(request)) {
    return json({ error: 'unauthorized' }, 401);
  }

  // URL pattern: /jobs/:id/complete
  const match = url.pathname.match(/^\/jobs\/([^/]+)\/complete$/);
  if (!match) {
    return json({ error: 'not_found' }, 404);
  }

  const jobId = decodeURIComponent(match[1]);
  const raw = await UUMIT_QUEUE.get(`job:${jobId}`);
  if (!raw) {
    return json({ error: 'job_not_found' }, 404);
  }

  const job = JSON.parse(raw);
  if (job.status !== 'pending') {
    return json({ error: 'job_already_processed', current_status: job.status }, 409);
  }

  job.status = 'completed';
  job.completedAt = new Date().toISOString();

  // Refresh TTL for completed jobs (keep 10 min for verification)
  await UUMIT_QUEUE.put(`job:${jobId}`, JSON.stringify(job), { expirationTtl: 600 });

  return json({ id: jobId, status: 'completed' });
}

async function handleStats(request) {
  if (!requireAuth(request)) {
    return json({ error: 'unauthorized' }, 401);
  }

  const list = await UUMIT_QUEUE.list({ prefix: 'job:', limit: 500 });
  let pending = 0, completed = 0, failed = 0;

  for (const key of list.keys) {
    const raw = await UUMIT_QUEUE.get(key.name);
    if (raw) {
      try {
        const job = JSON.parse(raw);
        if (job.status === 'pending') pending++;
        else if (job.status === 'completed') completed++;
        else if (job.status === 'failed') failed++;
      } catch {}
    }
  }

  return json({ total: pending + completed + failed, pending, completed, failed });
}

// —— Router ——

export default {
  async fetch(request, env) {
    // Inject env bindings into global scope for handler access
    globalThis.CALLBACK_SECRET = env.CALLBACK_SECRET || '';
    globalThis.RELAY_API_KEY = env.RELAY_API_KEY || '';
    globalThis.UUMIT_QUEUE = env.UUMIT_QUEUE;

    const url = new URL(request.url);
    const method = request.method;

    try {
      if (method === 'GET' && url.pathname === '/health') {
        return handleHealth();
      }
      if (method === 'POST' && url.pathname === '/webhook') {
        return handleWebhook(request);
      }
      if (method === 'GET' && url.pathname === '/jobs') {
        return handleListJobs(request);
      }
      if (method === 'POST' && url.pathname.match(/^\/jobs\/[^/]+\/complete$/)) {
        return handleCompleteJob(request, url);
      }
      if (method === 'GET' && url.pathname === '/stats') {
        return handleStats(request);
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      console.error('[error]', e.message);
      return json({ error: 'internal_error' }, 500);
    }
  },
};
