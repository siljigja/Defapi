const { analyzeInput } = require('../services/analyzerService');
const { updateScanJob } = require('../models/scanJob');
const { createReport } = require('../models/report');
const { saveVulnerabilities } = require('../models/vulnerability');
const { saveReportJson } = require('../services/storageService');
const { logger } = require('../utils/logger');

/**
 * Processes a single scan job from the queue.
 * @param {object} job The job object from the database.
 * @param {object} payload The job payload containing input data.
 * @returns {Promise<void>}
 */
async function processScanJob(job, payload) {
  try {
    // 1. Update job status to 'running'
    await updateScanJob(job.id, { status: 'running', startedAt: new Date(), error: null });

    // 2. Perform the analysis by calling the analyzer service
    const analysis = await analyzeInput({
      project_id: job.projectId,
      input_type: payload.inputType,
      content: payload.content,
      file_path: payload.filePath || null,
    });

    // 3. Create a report from the analysis results
    const report = await createReport({
      scanId: job.id,
      projectId: job.projectId,
      userId: job.userId,
      issues: analysis.issues,
    });

    // 4. Save vulnerabilities and the full JSON report
    await saveVulnerabilities(report.id, report.issues);
    await saveReportJson(report.id, report);

    // 5. Update job status to 'completed'
    await updateScanJob(job.id, { status: 'completed', finishedAt: new Date(), reportId: report.id });

    logger.info('스캔 작업 완료', { jobId: job.id, reportId: report.id });

  } catch (error) {
    logger.error('스캔 작업 실패', { jobId: job.id, error: error.message });
    // On error, update job status to 'failed'
    await updateScanJob(job.id, { status: 'failed', finishedAt: new Date(), error: error.message });
  }
}

module.exports = {
  processScanJob,
};
