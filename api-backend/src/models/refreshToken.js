const { withDb, readDb } = require('./index');

const mapToken = (row) => {
  if (!row) return null;
  return {
    token: row.token,
    userId: row.userId || row.user_id,
    expiresAt: row.expiresAt || row.expires_at
  };
};

const saveRefreshToken = async ({ token, userId, expiresAt }) => {
  await withDb((db) => {
    db.refreshTokens = db.refreshTokens || [];
    const existing = db.refreshTokens.find((row) => row.token === token);
    if (existing) {
      existing.userId = userId;
      existing.expiresAt = expiresAt;
      return existing;
    }
    db.refreshTokens.push({ token, userId, expiresAt });
    return token;
  });
};

const findRefreshToken = async (token) => {
  const db = await readDb();
  const entry = (db.refreshTokens || []).find((row) => row.token === token);
  return mapToken(entry);
};

const deleteRefreshToken = async (token) => {
  await withDb((db) => {
    db.refreshTokens = (db.refreshTokens || []).filter((row) => row.token !== token);
    return db.refreshTokens;
  });
};

module.exports = {
  saveRefreshToken,
  findRefreshToken,
  deleteRefreshToken
};

