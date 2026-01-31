const { withDb, readDb, generateId } = require('./index');
const { getVulnerabilitiesByReport } = require('./vulnerability');

const buildSummary = (issues = []) => {
  const total = issues.length;
  const high = issues.filter((item) => item.severity === 'High' || item.severity === 'Critical').length;
  return {
    totalIssues: total,
    highSeverity: high,
    recommendation:
      high > 0
        ? 'High 등급 취약점을 우선적으로 수정하세요.'
        : '발견된 취약점이 적습니다. 기본 보안 점검을 계속 유지하세요.'
  };
};

const mapReportRow = (row, issues = []) => {
  if (!row) return null;
  return {
    id: row.id,
    scanId: row.scanId || row.scan_id,
    projectId: row.projectId || row.project_id,
    userId: row.userId || row.user_id,
    issues: issues.length > 0 ? issues : row.issues || [],
    summary: row.summary || buildSummary(issues || row.issues || []),
    generatedAt: row.generatedAt || row.generated_at
  };
};

const createReport = async ({ scanId, projectId, userId, issues }) => {
  const id = generateId('rpt');
  const now = new Date().toISOString();
  const summary = buildSummary(issues);
  const report = {
    id,
    scanId,
    projectId,
    userId,
    summary,
    generatedAt: now,
    issues: issues || []
  };

  await withDb((db) => {
    db.reports = db.reports || [];
    db.reports.push(report);
    return report;
  });

  return mapReportRow(report, issues);
};

const findReportById = async (id) => {
  const db = await readDb();
  const report = (db.reports || []).find((row) => row.id === id);
  if (!report) return null;
  const issues = await getVulnerabilitiesByReport(id);
  return mapReportRow(report, issues);
};

const findReportByScanId = async (scanId) => {
  const db = await readDb();
  const report = (db.reports || []).find((row) => (row.scanId || row.scan_id) === scanId);
  if (!report) return null;
  const issues = await getVulnerabilitiesByReport(report.id);
  return mapReportRow(report, issues);
};

const listReportsByProject = async (projectId) => {
  const db = await readDb();
  return (db.reports || [])
    .filter((row) => (row.projectId || row.project_id) === projectId)
    .sort((a, b) => new Date(b.generatedAt || 0) - new Date(a.generatedAt || 0))
    .map((row) => mapReportRow(row, []));
};

module.exports = {
  createReport,
  findReportById,
  findReportByScanId,
  listReportsByProject
};
