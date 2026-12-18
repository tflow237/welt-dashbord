const crypto = require('crypto');
const db = require('../db/database');

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function createTokenPair() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, tokenHash: hashToken(token) };
}

function hashToken(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    throw new Error('Lien de consommation invalide.');
  }
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function isExpiredDate(expiryDate, today = new Date().toISOString().slice(0, 10)) {
  if (expiryDate == null) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    throw new Error('Date d’expiration invalide pour le lien de consommation.');
  }
  const parsedExpiry = new Date(`${expiryDate}T00:00:00.000Z`);
  const parsedToday = new Date(`${today}T00:00:00.000Z`);
  if (
    Number.isNaN(parsedExpiry.getTime())
    || Number.isNaN(parsedToday.getTime())
    || parsedExpiry.toISOString().slice(0, 10) !== expiryDate
    || parsedToday.toISOString().slice(0, 10) !== today
  ) {
    throw new Error('Date d’expiration invalide pour le lien de consommation.');
  }
  return expiryDate < today;
}

function buildPublicSnapshot(client, usedGb) {
  return {
    name: client.type === 'ssh' ? client.identifier : `Compte ZiVPN #${client.id}`,
    usedGb: Number.isFinite(usedGb) ? usedGb : null,
    quotaGb: client.quota_gb == null ? null : client.quota_gb,
    remainingGb: Number.isFinite(usedGb) && client.quota_gb != null
      ? Math.max(0, client.quota_gb - usedGb)
      : null,
    expiryDate: client.expiry_date || null
  };
}

function findPublicSnapshot(token, today) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const row = db.prepare(`
    SELECT id, type, identifier, quota_gb, expiry_date, deleted
    FROM clients
    WHERE usage_share_token_hash = ?
  `).get(hashToken(token));
  if (!row || row.deleted || isExpiredDate(row.expiry_date, today)) return null;
  const clients = require('./clients');
  return buildPublicSnapshot(row, clients.clientUsageGb(row));
}

function rotateForClient(clientId) {
  const pair = createTokenPair();
  const result = db.prepare(`
    UPDATE clients
    SET usage_share_token_hash = ?
    WHERE id = ? AND deleted = 0
  `).run(pair.tokenHash, clientId);
  if (result.changes !== 1) throw new Error('Compte client introuvable.');
  return pair.token;
}

function revokeForClient(clientId) {
  db.prepare('UPDATE clients SET usage_share_token_hash = NULL WHERE id = ? AND deleted = 0')
    .run(clientId);
}

module.exports = {
  createTokenPair,
  hashToken,
  isExpiredDate,
  buildPublicSnapshot,
  findPublicSnapshot,
  rotateForClient,
  revokeForClient
};
