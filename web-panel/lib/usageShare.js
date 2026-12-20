const crypto = require('crypto');
const db = require('../db/database');
const config = require('../config');

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const ENCRYPTION_KEY = crypto.createHash('sha256')
  .update(config.USAGE_LINK_ENCRYPTION_KEY, 'utf8')
  .digest();

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    encrypted.toString('base64')
  ].join(':');
}

function decryptToken(encryptedToken, expectedHash) {
  const [version, ivText, tagText, dataText] = String(encryptedToken || '').split(':');
  if (version !== 'v1' || !ivText || !tagText || !dataText) {
    throw new Error('Le lien enregistré ne peut pas être déchiffré. Crée un nouveau lien.');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, Buffer.from(ivText, 'base64'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    const token = Buffer.concat([
      decipher.update(Buffer.from(dataText, 'base64')),
      decipher.final()
    ]).toString('utf8');
    if (!TOKEN_PATTERN.test(token) || hashToken(token) !== expectedHash) {
      throw new Error('Le lien enregistré ne correspond pas à son empreinte.');
    }
    return token;
  } catch {
    throw new Error('Le lien enregistré ne peut pas être déchiffré. Crée un nouveau lien.');
  }
}

function createTokenPair() {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, tokenHash: hashToken(token), encryptedToken: encryptToken(token) };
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
    name: client.type === 'ssh'
      ? client.identifier
      : client.type === 'xui'
        ? client.email
        : `Compte ZiVPN #${client.id}`,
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
  const tokenHash = hashToken(token);
  const row = db.prepare(`
    SELECT id, type, identifier, quota_gb, expiry_date, deleted
    FROM clients
    WHERE usage_share_token_hash = ?
  `).get(tokenHash);
  if (row) {
    if (row.deleted || isExpiredDate(row.expiry_date, today)) return null;
    const clients = require('./clients');
    return buildPublicSnapshot(row, clients.clientUsageGb(row));
  }

  const xuiAccount = db.prepare(`
    SELECT id, email, quota_gb, expiry_date, usage_gb, deleted
    FROM xui_clients
    WHERE usage_share_token_hash = ?
  `).get(tokenHash);
  if (!xuiAccount || xuiAccount.deleted || isExpiredDate(xuiAccount.expiry_date, today)) return null;
  return buildPublicSnapshot({
    id: xuiAccount.id,
    type: 'xui',
    email: xuiAccount.email,
    quota_gb: xuiAccount.quota_gb,
    expiry_date: xuiAccount.expiry_date
  }, Number.isFinite(Number(xuiAccount.usage_gb)) ? Number(xuiAccount.usage_gb) : null);
}

function rotateForTable(table, clientId) {
  const pair = createTokenPair();
  const result = db.prepare(`
    UPDATE clients
    SET usage_share_token_hash = ?, usage_share_token_encrypted = ?
    WHERE id = ? AND deleted = 0
  `.replace('clients', table)).run(pair.tokenHash, pair.encryptedToken, clientId);
  if (result.changes !== 1) throw new Error('Compte client introuvable.');
  return pair.token;
}

function rotateForClient(clientId) {
  return rotateForTable('clients', clientId);
}

function rotateForXuiClient(clientId) {
  return rotateForTable('xui_clients', clientId);
}

function getTokenForTable(table, clientId) {
  const row = db.prepare(`
    SELECT usage_share_token_hash, usage_share_token_encrypted
    FROM clients
    WHERE id = ? AND deleted = 0
  `.replace('clients', table)).get(clientId);
  if (!row || !row.usage_share_token_hash || !row.usage_share_token_encrypted) return null;
  return decryptToken(row.usage_share_token_encrypted, row.usage_share_token_hash);
}

function getTokenForClient(clientId) {
  return getTokenForTable('clients', clientId);
}

function getTokenForXuiClient(clientId) {
  return getTokenForTable('xui_clients', clientId);
}

function revokeForClient(clientId) {
  db.prepare('UPDATE clients SET usage_share_token_hash = NULL, usage_share_token_encrypted = NULL WHERE id = ? AND deleted = 0')
    .run(clientId);
}

function revokeForXuiClient(clientId) {
  db.prepare('UPDATE xui_clients SET usage_share_token_hash = NULL, usage_share_token_encrypted = NULL WHERE id = ? AND deleted = 0')
    .run(clientId);
}

module.exports = {
  createTokenPair,
  encryptToken,
  decryptToken,
  hashToken,
  isExpiredDate,
  buildPublicSnapshot,
  findPublicSnapshot,
  rotateForClient,
  rotateForXuiClient,
  getTokenForClient,
  getTokenForXuiClient,
  revokeForClient,
  revokeForXuiClient
};
