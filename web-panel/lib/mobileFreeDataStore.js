const crypto = require('node:crypto');
const db = require('../db/database');
const config = require('../config');
const mobileIdentity = require('./mobileIdentity');
const mobileProfileStore = require('./mobileProfileStore');

const SETTING_KEY = 'mobile_free_data_v1';
const STORAGE_AAD = Buffer.from('TFLOW-MOBILE-FREE-DATA-V1', 'utf8');

function getStorageKey() {
  const encoded = config.MOBILE_PROFILE_STORAGE_KEY;
  if (!encoded) throw new Error('MOBILE_PROFILE_STORAGE_KEY n’est pas configurée.');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw new Error('MOBILE_PROFILE_STORAGE_KEY doit être une clé base64 canonique de 32 octets.');
  }
  return key;
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getStorageKey(), iv);
  cipher.setAAD(STORAGE_AAD);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  });
}

function decrypt(value) {
  try {
    const envelope = JSON.parse(value);
    if (!envelope || envelope.version !== 1) throw new Error('Unsupported settings version.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getStorageKey(), Buffer.from(envelope.iv, 'base64'));
    decipher.setAAD(STORAGE_AAD);
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final()
    ]).toString('utf8');
    const settings = JSON.parse(plaintext);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('Invalid settings object.');
    }
    return settings;
  } catch {
    throw new Error('Les réglages FREE DATA enregistrés ne peuvent pas être déchiffrés. Vérifie la clé de stockage mobile.');
  }
}

function getSettings() {
  const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(SETTING_KEY);
  if (!row) return { profile: null, installationIds: [], validUntil: 0, durationMinutes: 360 };
  return decrypt(row.value);
}

function saveSettings({ profile, installationIds, durationMinutes }) {
  const normalizedProfile = mobileProfileStore.validateTemplate(profile);
  const uniqueIds = [...new Set(installationIds
    .map((id) => mobileIdentity.normalizeInstallationId(id))
    .filter(Boolean))];
  if (uniqueIds.length > 100) throw new Error('La liste FREE DATA est limitée à 100 appareils.');
  if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440) {
    throw new Error('La durée FREE DATA doit être comprise entre 5 et 1440 minutes.');
  }
  const settings = {
    profile: normalizedProfile,
    installationIds: uniqueIds,
    durationMinutes,
    validUntil: Date.now() + durationMinutes * 60 * 1000
  };
  const encrypted = encrypt(settings);
  const allowedHashes = uniqueIds.map((id) => mobileIdentity.hashInstallationId(id));
  db.transaction(() => {
    db.prepare(`
      INSERT INTO panel_settings (key, value, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    `).run(SETTING_KEY, encrypted);
    if (allowedHashes.length) {
      const placeholders = allowedHashes.map(() => '?').join(', ');
      db.prepare(`
        DELETE FROM mobile_free_data_devices
        WHERE installation_id_hash NOT IN (${placeholders})
      `).run(...allowedHashes);
    } else {
      db.prepare('DELETE FROM mobile_free_data_devices').run();
    }
  })();
  return settings;
}

module.exports = { getSettings, saveSettings, encrypt, decrypt };
