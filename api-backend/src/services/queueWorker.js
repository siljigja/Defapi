const EventEmitter = require('node:events');
const { processScanJob } = require('../jobs/scanJobProcessor');
const { updateScanJob } = require('../models/scanJob');
const { findReportByScanId } = require('../models/report');
const { logger } = require('../utils/logger');

const emitter = new EventEmitter();
const queue = [];
let processing = false;

const processNext = async () => {
  if (processing || queue.length === 0) {
    return;
  }
  processing = true;
  const item = queue.shift();

  if (!item) {
    processing = false;
    return;
  }

  const { job, payload } = item;

  // The external processor handles its own errors and status updates.
  await processScanJob(job, payload);

  emitter.emit('processed', { jobId: job.id });

  processing = false;
  // Use setImmediate to avoid blocking the event loop and allow other operations.
  setImmediate(processNext);
};

const enqueueScan = async (job, payload) => {
  // Check if a report for this scan already exists.
  const existingReport = await findReportByScanId(job.id);
  if (existingReport) {
    logger.info('Skipping scan, report already exists.', { jobId: job.id, reportId: existingReport.id });
    if (job.status !== 'completed') {
      await updateScanJob(job.id, { status: 'completed', reportId: existingReport.id });
    }
    return;
  }

  queue.push({ job, payload });
  
  // Kick off the processor only if it's not already running.
  if (!processing) {
    processNext().catch(err => {
      logger.error('Error starting queue processor', { error: err.message });
    });
  }
};

const on = (...args) => emitter.on(...args);

module.exports = {
  enqueueScan,
  on,
};
