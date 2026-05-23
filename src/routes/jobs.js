const queue = require('../services/queue');

function listJobs(req, res) {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const jobs = queue.getPendingJobs(limit);
  res.json({
    count: jobs.length,
    jobs,
  });
}

function completeJob(req, res) {
  const { id } = req.params;
  if (!id) return res.status(400).json({ error: 'missing_job_id' });

  const job = queue.getJob(id);
  if (!job) return res.status(404).json({ error: 'job_not_found' });

  if (job.status !== 'pending') {
    return res.status(409).json({
      error: 'job_already_processed',
      current_status: job.status,
    });
  }

  const result = queue.markComplete(id);
  res.json(result);
}

function getStats(req, res) {
  res.json(queue.getQueueStats());
}

module.exports = { listJobs, completeJob, getStats };
