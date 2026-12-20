const crypto = require('node:crypto');
const db = require('../db/database');
const config = require('../config');

const SETTING_KEY = 'xui_panel_default_config_v1';
const PANEL_SETTING_PREFIX = 'xui_panel_config_v1:';
const STORAGE_AAD = Buffer.from('TFLOW-XUI-PANEL-CONFIG-V1', 'utf8');

function getEncryptionKey() {
  const secret = config.USAGE_LINK_ENCRYPTION_KEY || config.SESSION_SECRET;
  if (!secret) throw new Error('Configure USAGE_LINK_ENCRYPTION_KEY ou SESSION_SECRET pour chiffrer les identifiants 3x-ui.');
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  cipher.setAAD(STORAGE_AAD);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join(':');
}

function decrypt(value) {
  const [version, ivText, tagText, ciphertextText] = String(value || '').split(':');
  if (version !== 'v1' || !ivText || !tagText || !ciphertextText) {
    throw new Error('La configuration XUI enregistrée est illisible. Saisis-la à nouveau.');
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivText, 'base64'));
    decipher.setAAD(STORAGE_AAD);
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    const json = Buffer.concat([
      decipher.update(Buffer.from(ciphertextText, 'base64')),
      decipher.final()
    ]).toString('utf8');
    const settings = JSON.parse(json);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('Invalid stored panel config.');
    }
    return settings;
  } catch {
    throw new Error('La configuration XUI enregistrée ne peut pas être déchiffrée. Vérifie la clé de chiffrement puis réessaie.');
  }
}

function getDefaultPanelConfig() {
  const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(SETTING_KEY);
  return row ? decrypt(row.value) : null;
}

function getStoredPanelConfigs() {
  const rows = db.prepare(`
    SELECT key, value FROM panel_settings
    WHERE key = ? OR key LIKE ?
  `).all(SETTING_KEY, `${PANEL_SETTING_PREFIX}%`);
  const settings = new Map();
  for (const row of rows) {
    const panel = decrypt(row.value);
    if (!panel || typeof panel.id !== 'string' || !panel.id) {
      throw new Error('Une configuration XUI enregistrée ne contient pas d’identifiant de panel.');
    }
    settings.set(panel.id, panel);
  }
  return [...settings.values()];
}

function savePanelConfig(settings) {
  if (!settings || typeof settings.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(settings.id)) {
    throw new Error('Identifiant de panel XUI invalide.');
  }
  const value = encrypt(settings);
  const key = settings.id === 'default'
    ? SETTING_KEY
    : `${PANEL_SETTING_PREFIX}${settings.id}`;
  db.prepare(`
    INSERT INTO panel_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(key, value);
}

function deletePanelConfig(panelId) {
  if (!panelId || panelId === 'default') throw new Error('Le panel default ne peut pas être supprimé.');
  db.prepare('DELETE FROM panel_settings WHERE key = ?')
    .run(`${PANEL_SETTING_PREFIX}${panelId}`);
}

function saveDefaultPanelConfig(settings) {
  savePanelConfig({ ...settings, id: 'default' });
}

module.exports = {
  getDefaultPanelConfig,
  getStoredPanelConfigs,
  savePanelConfig,
  deletePanelConfig,
  saveDefaultPanelConfig,
  encrypt,
  decrypt
};