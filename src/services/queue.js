const crypto = require('crypto');
const config = require('../config');

const jobs = new Map();
const requestIndex = new Map();

function generateJobId() {
  return `job_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}

function enqueue(payload, meta) {
  // Deduplicate by request ID
  if (meta && meta.requestId && requestIndex.has(meta.requestId)) {
    const existingId = requestIndex.get(meta.requestId);
    const existing = jobs.get(existingId);
    if (existing) {
      return { id: existingId, type: existing.type, duplicate: true };
    }
  }

  // Evict oldest if full
  if (jobs.size >= config.MAX_QUEUE_SIZE) {
    const oldest = [...jobs.entries()]
      .sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (oldest) {
      if (oldest[1].meta && oldest[1].meta.requestId) {
        requestIndex.delete(oldest[1].meta.requestId);
      }
      jobs.delete(oldest[0]);
    }
  }

  const id = generateJobId();
  const type = payload.event_type ? 'event' : 'invoke';
  const now = Date.now();

  const entry = {
    id,
    status: 'pending',
    payload,
    meta: meta || {},
    type,
    createdAt: now,
    expiresAt: now + (config.JOB_TTL_SEC * 1000),
    completedAt: null,
  };

  jobs.set(id, entry);

  if (meta && meta.requestId) {
    requestIndex.set(meta.requestId, id);
  }

  return { id, type };
}

function getPendingJobs(limit = 50) {
  const now = Date.now();
  return [...jobs.values()]
    .filter(j => j.status === 'pending' && j.expiresAt > now)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, limit)
    .map(({ id, type, payload, meta, createdAt }) => ({
      id, type, payload, meta, createdAt: new Date(createdAt).toISOString(),
    }));
}

function markComplete(jobId) {
  const job = jobs.get(jobId);
  if (!job) return null;
  job.status = 'completed';
  job.completedAt = Date.now();
  return { id: jobId, status: 'completed' };
}

function markFailed(jobId, error) {
  const job = jobs.get(jobId);
  if (!job) return null;
  job.status = 'failed';
  job.completedAt = Date.now();
  job.error = error;
  return { id: jobId, status: 'failed', error };
}

function getJob(jobId) {
  return jobs.get(jobId) || null;
}

function getQueueStats() {
  const now = Date.now();
  const all = [...jobs.values()];
  return {
    total: all.length,
    pending: all.filter(j => j.status === 'pending' && j.expiresAt > now).length,
    completed: all.filter(j => j.status === 'completed').length,
    failed: all.filter(j => j.status === 'failed').length,
    expired: all.filter(j => j.expiresAt <= now).length,
  };
}

function startCleanup(intervalMs = 60000) {
  setInterval(() => {
    const now = Date.now();
    for (const [id, job] of jobs) {
      if (job.expiresAt <= now ||
          (job.status === 'completed' && job.completedAt && (now - job.completedAt > 600000))) {
        if (job.meta && job.meta.requestId) {
          requestIndex.delete(job.meta.requestId);
        }
        jobs.delete(id);
      }
    }
  }, intervalMs);
}

module.exports = {
  enqueue,
  getPendingJobs,
  markComplete,
  markFailed,
  getJob,
  getQueueStats,
  startCleanup,
};
