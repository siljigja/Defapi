const { withDb, readDb, generateId } = require('./index');

const mapScanJobRow = (row) => {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.projectId || row.project_id,
    userId: row.userId || row.user_id,
    inputType: row.inputType || row.input_type,
    options: row.options || {},
    payloadSummary: row.payloadSummary || row.payload_summary || {},
    status: row.status,
    reportId: row.reportId || row.report_id,
    submittedAt: row.submittedAt || row.submitted_at,
    startedAt: row.startedAt || row.started_at,
    finishedAt: row.finishedAt || row.finished_at,
    error: row.error,
    updatedAt: row.updatedAt || row.updated_at
  };
};

const createScanJob = async ({ projectId, userId, inputType, options, payloadSummary }) => {
  const id = generateId('scan');
  const now = new Date().toISOString();
  const job = {
    id,
    projectId,
    userId,
    inputType,
    options: options || {},
    payloadSummary: payloadSummary || {},
    status: 'queued',
    reportId: null,
    submittedAt: now,
    startedAt: null,
    finishedAt: null,
    error: null,
    updatedAt: now
  };

  await withDb((db) => {
    db.scanJobs = db.scanJobs || [];
    db.scanJobs.push(job);
    return job;
  });
  return mapScanJobRow(job);
};

const updateScanJob = async (id, patch) => {
  const entries = Object.entries(patch || {}).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return findScanJobById(id);
  }

  let updated = null;
  await withDb((db) => {
    db.scanJobs = db.scanJobs || [];
    const target = db.scanJobs.find((row) => row.id === id);
    if (!target) return null;
    entries.forEach(([key, value]) => {
      target[key] = value;
    });
    target.updatedAt = new Date().toISOString();
    updated = target;
    return target;
  });

  return mapScanJobRow(updated);
};

const findScanJobById = async (id) => {
  const db = await readDb();
  const job = (db.scanJobs || []).find((row) => row.id === id);
  return mapScanJobRow(job);
};

const listScansByProject = async (projectId) => {
  const db = await readDb();
  return (db.scanJobs || [])
    .filter((row) => (row.projectId || row.project_id) === projectId)
    .sort((a, b) => new Date(b.submittedAt || 0) - new Date(a.submittedAt || 0))
    .map(mapScanJobRow);
};

module.exports = {
  createScanJob,
  updateScanJob,
  findScanJobById,
  listScansByProject
};
