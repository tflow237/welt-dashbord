const crypto = require('crypto');
const config = require('../config');

const SETTING_KEY = 'mobile_profile_v1';
const STORAGE_AAD = Buffer.from('TFLOW-MOBILE-PROFILE-V1', 'utf8');
const REQUIRED_FIELDS = {
  appVersion: 'number',
  ConfigValidityDate: 'number',
  ConnectionMode: 'string',
  isHTTPDirect: 'boolean',
  isPayloadAfterTLS: 'boolean',
  isLockConfig: 'boolean',
  isLockAppSettings: 'boolean',
  isEnableUdp: 'boolean',
  UDPAddr: 'string',
  isEnableDNS: 'boolean',
  DNS1: 'string',
  DNS2: 'string',
  ConfigMsg: 'string',
  onlyMobileData: 'boolean',
  TLSVersion: 'string',
  CurrentPayload: 'string',
  ServerSSH: 'string',
  ServerProxy: 'string',
  ServerSNI: 'string',
  LockEditLogin: 'boolean',
  ConfigAuthData: 'string'
};

function getStorageKey(value) {
  if (!value) throw new Error('MOBILE_PROFILE_STORAGE_KEY is not configured.');
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error('MOBILE_PROFILE_STORAGE_KEY must be a canonical base64-encoded 32-byte key.');
  }
  return key;
}

function validateTemplate(template) {
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    throw new Error('La configuration mobile doit être un objet JSON.');
  }
  for (const [field, type] of Object.entries(REQUIRED_FIELDS)) {
    if (typeof template[field] !== type) {
      throw new Error(`Champ de configuration mobile invalide : ${field}.`);
    }
  }
  if (!Number.isInteger(template.appVersion) || template.appVersion < 22) {
    throw new Error('La configuration mobile doit utiliser appVersion 22 ou supérieur.');
  }
  if (!['MODO_HTTP', 'MODO_HTTPS'].includes(template.ConnectionMode)) {
    throw new Error('ConnectionMode doit être MODO_HTTP ou MODO_HTTPS.');
  }
  if (!template.ServerSSH.trim()) throw new Error('ServerSSH ne peut pas être vide.');
  return JSON.parse(JSON.stringify(template));
}

function encryptTemplate(template, encodedKey) {
  const normalized = validateTemplate(template);
  const key = getStorageKey(encodedKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(STORAGE_AAD);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(normalized), 'utf8')),
    cipher.final()
  ]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  });
}

function decryptTemplate(encryptedValue, encodedKey) {
  const key = getStorageKey(encodedKey);
  const envelope = JSON.parse(encryptedValue);
  if (!envelope || envelope.version !== 1) throw new Error('Version de configuration mobile non prise en charge.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAAD(STORAGE_AAD);
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final()
  ]);
  return validateTemplate(JSON.parse(plaintext.toString('utf8')));
}

function getTemplate() {
  const db = require('../db/database');
  const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(SETTING_KEY);
  if (!row) return null;
  return decryptTemplate(row.value, config.MOBILE_PROFILE_STORAGE_KEY);
}

function saveTemplate(template) {
  const db = require('../db/database');
  const encrypted = encryptTemplate(template, config.MOBILE_PROFILE_STORAGE_KEY);
  db.prepare(`
    INSERT INTO panel_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(SETTING_KEY, encrypted);
}

function isConfigured() {
  const db = require('../db/database');
  return !!db.prepare('SELECT 1 FROM panel_settings WHERE key = ?').get(SETTING_KEY);
}

function isStorageKeyConfigured() {
  try {
    getStorageKey(config.MOBILE_PROFILE_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  encryptTemplate,
  decryptTemplate,
  validateTemplate,
  getTemplate,
  saveTemplate,
  isConfigured,
  isStorageKeyConfigured
};
