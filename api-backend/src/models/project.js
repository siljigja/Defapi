const { withDb, readDb, generateId } = require('./index');

const mapArtifactRow = (row) => ({
  id: row.id,
  projectId: row.projectId || row.project_id,
  filename: row.filename,
  originalName: row.originalName || row.original_name,
  storagePath: row.storagePath || row.storage_path,
  mimeType: row.mimeType || row.mime_type,
  size: row.size !== null && row.size !== undefined ? Number(row.size) : null,
  uploadedAt: row.uploadedAt || row.uploaded_at
});

const mapProjectRow = (row, artifacts = []) => {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.userId || row.user_id,
    name: row.name,
    language: row.language,
    description: row.description,
    visibility: row.visibility,
    createdAt: row.createdAt || row.created_at,
    updatedAt: row.updatedAt || row.updated_at,
    artifacts
  };
};

const createProject = async ({ userId, name, language, description, visibility = 'private' }) => {
  const id = generateId('prj');
  const now = new Date().toISOString();
  const project = {
    id,
    userId,
    name,
    language,
    description,
    visibility,
    createdAt: now,
    updatedAt: now
  };

  await withDb((db) => {
    db.projects = db.projects || [];
    db.projects.push(project);
    return project;
  });

  return mapProjectRow(project, []);
};

const listProjectsByUser = async (userId) => {
  const db = await readDb();
  const projects = (db.projects || [])
    .filter((row) => row.userId === userId)
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  if (projects.length === 0) return [];

  const artifactsByProject = (db.projectArtifacts || []).reduce((acc, row) => {
    const projectId = row.projectId || row.project_id;
    if (!acc[projectId]) acc[projectId] = [];
    acc[projectId].push(mapArtifactRow(row));
    return acc;
  }, {});

  return projects.map((row) => mapProjectRow(row, artifactsByProject[row.id] || []));
};

const findProjectById = async (id) => {
  const db = await readDb();
  const project = (db.projects || []).find((row) => row.id === id);
  if (!project) return null;

  const artifacts = (db.projectArtifacts || [])
    .filter((row) => (row.projectId || row.project_id) === id)
    .sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0))
    .map(mapArtifactRow);
  return mapProjectRow(project, artifacts);
};

const appendArtifact = async (projectId, artifact) => {
  const id = generateId('artifact');
  const record = {
    id,
    projectId,
    filename: artifact.filename,
    originalName: artifact.originalName,
    storagePath: artifact.storagePath,
    mimeType: artifact.mimeType,
    size: artifact.size,
    uploadedAt: artifact.uploadedAt || new Date().toISOString()
  };

  await withDb((db) => {
    db.projectArtifacts = db.projectArtifacts || [];
    db.projectArtifacts.push(record);
    return record;
  });

  return mapArtifactRow(record);
};

module.exports = {
  createProject,
  listProjectsByUser,
  findProjectById,
  appendArtifact
};
