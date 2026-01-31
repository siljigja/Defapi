const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { logger } = require('../utils/logger');
const { config } = require('../config/env');

const dataFilePath = config.dataFile || path.resolve(process.cwd(), 'storage', 'data', 'db.json');

const defaultState = {
  users: [],
  refreshTokens: [],
  projects: [],
  projectArtifacts: [],
  scanJobs: [],
  reports: [],
  vulnerabilities: [],
  feedback: []
};

const ensureDataFile = async () => {
  await fs.promises.mkdir(path.dirname(dataFilePath), { recursive: true });
  try {
    await fs.promises.access(dataFilePath, fs.constants.F_OK);
  } catch (_err) {
    await fs.promises.writeFile(dataFilePath, JSON.stringify(defaultState, null, 2), 'utf8');
    logger.info(`로컬 데이터 저장소를 초기화했습니다. (${dataFilePath})`);
  }
};

const readDb = async () => {
  await ensureDataFile();
  try {
    const raw = await fs.promises.readFile(dataFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...defaultState, ...parsed };
  } catch (error) {
    logger.error('로컬 데이터 읽기 실패, 기본 상태로 초기화합니다.', { error: error.message });
    return { ...defaultState };
  }
};

const writeDb = async (data) => {
  await fs.promises.writeFile(dataFilePath, JSON.stringify(data, null, 2), 'utf8');
};

const withDb = async (mutator) => {
  const db = await readDb();
  const result = await mutator(db);
  await writeDb(db);
  return result;
};

const initDataStores = async () => ensureDataFile();

const generateId = (prefix) => `${prefix}_${randomUUID()}`;

module.exports = {
  readDb,
  writeDb,
  withDb,
  initDataStores,
  generateId
};
