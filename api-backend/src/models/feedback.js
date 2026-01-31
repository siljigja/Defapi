const { withDb, readDb, generateId } = require('./index');

const mapFeedbackRow = (row) => ({
  id: row.id,
  reportId: row.reportId || row.report_id,
  issueId: row.issueId || row.issue_id,
  verdict: row.verdict,
  comment: row.comment,
  userId: row.userId || row.user_id,
  createdAt: row.createdAt || row.created_at
});

const createFeedback = async ({ reportId, issueId, verdict, comment, userId }) => {
  const id = generateId('fbk');
  const now = new Date().toISOString();
  const record = {
    id,
    reportId,
    issueId,
    verdict,
    comment: comment || null,
    userId,
    createdAt: now
  };

  await withDb((db) => {
    db.feedback = db.feedback || [];
    db.feedback.push(record);
    return record;
  });

  return mapFeedbackRow(record);
};

const listFeedbackForReport = async (reportId) => {
  const db = await readDb();
  return (db.feedback || [])
    .filter((row) => (row.reportId || row.report_id) === reportId)
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .map(mapFeedbackRow);
};

module.exports = {
  createFeedback,
  listFeedbackForReport
};
