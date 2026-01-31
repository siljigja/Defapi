const { withDb, readDb, generateId } = require('./index');

const mapUser = (row) => {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.passwordHash || row.password_hash || null,
    displayName: row.displayName || row.display_name,
    consentFlags: row.consentFlags || row.consent_flags || { dataRetention: false, shareForModel: false },
    createdAt: row.createdAt || row.created_at,
    updatedAt: row.updatedAt || row.updated_at
  };
};

const createUser = async ({ email, passwordHash, displayName, consentFlags }) => {
  const id = generateId('usr');
  const now = new Date().toISOString();
  const consent = consentFlags || { dataRetention: false, shareForModel: false };

  const user = {
    id,
    email,
    passwordHash: passwordHash || null,
    displayName,
    consentFlags: consent,
    createdAt: now,
    updatedAt: now
  };

  await withDb((db) => {
    db.users = db.users || [];
    db.users.push(user);
    return user;
  });

  return mapUser(user);
};

const findUserByEmail = async (email) => {
  const db = await readDb();
  const user = (db.users || []).find((item) => item.email === email);
  return mapUser(user);
};

const findUserById = async (id) => {
  const db = await readDb();
  const user = (db.users || []).find((item) => item.id === id);
  return mapUser(user);
};

module.exports = {
  createUser,
  findUserByEmail,
  findUserById
};
