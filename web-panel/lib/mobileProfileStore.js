const crypto = require('crypto');
const config = require('../config');

const LEGACY_SETTING_KEY = 'mobile_profile_v1';
const SETTING_KEYS = {
  ssh: 'mobile_profile_ssh_v1',
  xray: 'mobile_profile_xray_v1',
  v2ray: 'mobile_profile_v2ray_v1'
};
const STORAGE_AAD = Buffer.from('TFLOW-MOBILE-PROFILE-V1', 'utf8');
const DEFAULT_TEMPLATE = {
  appVersion: 22,
  Engine: 'ssh',
  CoreConfig: '',
  ConfigValidityDate: 0,
  ConnectionMode: 'MODO_HTTP',
  isHTTPDirect: false,
  isPayloadAfterTLS: false,
  isLockConfig: true,
  isLockAppSettings: true,
  isEnableUdp: false,
  UDPAddr: '',
  isEnableDNS: false,
  DNS1: '',
  DNS2: '',
  ConfigMsg: '',
  onlyMobileData: false,
  TLSVersion: 'auto',
  CurrentPayload: '',
  ServerSSH: '',
  ServerProxy: '',
  ServerSNI: '',
  LockEditLogin: true,
  ConfigAuthData: ''
};
const REQUIRED_FIELDS = {
  appVersion: 'number',
  Engine: 'string',
  CoreConfig: 'string',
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
  const normalized = { ...DEFAULT_TEMPLATE, ...template };
  for (const [field, type] of Object.entries(REQUIRED_FIELDS)) {
    if (typeof normalized[field] !== type) {
      throw new Error(`Champ de configuration mobile invalide : ${field}.`);
    }
  }
  if (!Number.isInteger(normalized.appVersion) || normalized.appVersion < 22) {
    throw new Error('La configuration mobile doit utiliser appVersion 22 ou supérieur.');
  }
  if (!['ssh', 'xray', 'v2ray'].includes(normalized.Engine)) {
    throw new Error('Engine doit être ssh, xray ou v2ray.');
  }
  if (!['MODO_HTTP', 'MODO_HTTPS'].includes(normalized.ConnectionMode)) {
    throw new Error('ConnectionMode doit être MODO_HTTP ou MODO_HTTPS.');
  }
  if (normalized.Engine === 'ssh' && !normalized.ServerSSH.trim()) {
    throw new Error('ServerSSH ne peut pas être vide.');
  }
  if (normalized.Engine !== 'ssh') {
    if (!normalized.CoreConfig.trim() || normalized.CoreConfig.length > 24 * 1024) {
      throw new Error('CoreConfig est vide ou dépasse 24 Ko.');
    }
    let coreConfig;
    try {
      coreConfig = JSON.parse(normalized.CoreConfig);
    } catch {
      throw new Error('CoreConfig doit être un JSON valide.');
    }
    if (!coreConfig || typeof coreConfig !== 'object' || Array.isArray(coreConfig)
      || !Array.isArray(coreConfig.outbounds) || coreConfig.outbounds.length === 0) {
      throw new Error('CoreConfig doit contenir au moins un outbound.');
    }
    if (!hasVlessUser(coreConfig)) {
      throw new Error('CoreConfig doit contenir un utilisateur VLESS dont l’ID sera fourni par le compte 3x-ui associé.');
    }
  }
  return JSON.parse(JSON.stringify(normalized));
}

function hasVlessUser(coreConfig) {
  return coreConfig.outbounds.some((outbound) => outbound
    && outbound.protocol === 'vless'
    && outbound.settings
    && Array.isArray(outbound.settings.vnext)
    && outbound.settings.vnext.some((server) => server
      && Array.isArray(server.users)
      && server.users.some((user) => user && typeof user.id === 'string' && user.id.trim())));
}

function bindXuiClientUuid(coreConfigText, clientUuid) {
  if (typeof clientUuid !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientUuid)) {
    throw new Error('3x-ui n’a pas fourni un UUID client valide.');
  }
  const coreConfig = JSON.parse(coreConfigText);
  let bound = 0;
  for (const outbound of coreConfig.outbounds) {
    if (outbound.protocol !== 'vless'
      || !outbound.settings
      || !Array.isArray(outbound.settings.vnext)) continue;
    for (const server of outbound.settings.vnext) {
      if (!server || !Array.isArray(server.users)) continue;
      for (const user of server.users) {
        if (!user || typeof user !== 'object') continue;
        user.id = clientUuid;
        bound += 1;
      }
    }
  }
  if (!bound) {
    throw new Error('CoreConfig ne contient aucun ID utilisateur VLESS à remplacer.');
  }
  const boundConfig = JSON.stringify(coreConfig);
  if (Buffer.byteLength(boundConfig, 'utf8') > 24 * 1024) {
    throw new Error('CoreConfig dépasse 24 Ko après insertion de l’UUID 3x-ui.');
  }
  return boundConfig;
}

function defaultTemplate(engine = DEFAULT_TEMPLATE.Engine) {
  return { ...DEFAULT_TEMPLATE, Engine: engine };
}

function createTemplateFromForm(form) {
  const fields = form && typeof form === 'object' ? form : {};
  const text = (name) => typeof fields[name] === 'string' ? fields[name] : '';
  const checked = (name) => fields[name] === 'on';
  return validateTemplate({
    ...DEFAULT_TEMPLATE,
    Engine: text('Engine').toLowerCase() || DEFAULT_TEMPLATE.Engine,
    CoreConfig: text('CoreConfig').trim(),
    ConnectionMode: text('ConnectionMode') || DEFAULT_TEMPLATE.ConnectionMode,
    isHTTPDirect: checked('isHTTPDirect'),
    isPayloadAfterTLS: checked('isPayloadAfterTLS'),
    isLockConfig: checked('isLockConfig'),
    isLockAppSettings: checked('isLockAppSettings'),
    isEnableUdp: checked('isEnableUdp'),
    UDPAddr: text('UDPAddr').trim(),
    isEnableDNS: checked('isEnableDNS'),
    DNS1: text('DNS1').trim(),
    DNS2: text('DNS2').trim(),
    ConfigMsg: text('ConfigMsg'),
    onlyMobileData: checked('onlyMobileData'),
    TLSVersion: text('TLSVersion') || DEFAULT_TEMPLATE.TLSVersion,
    CurrentPayload: text('CurrentPayload'),
    ServerSSH: text('ServerSSH').trim(),
    ServerProxy: text('ServerProxy').trim(),
    ServerSNI: text('ServerSNI').trim(),
    LockEditLogin: checked('LockEditLogin'),
    ConfigAuthData: ''
  });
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

function getTemplate(engine) {
  const db = require('../db/database');
  if (engine && !SETTING_KEYS[engine]) throw new Error('Moteur de profil mobile invalide.');
  if (engine) {
    const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(SETTING_KEYS[engine]);
    if (row) return decryptTemplate(row.value, config.MOBILE_PROFILE_STORAGE_KEY);
    const legacy = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(LEGACY_SETTING_KEY);
    if (!legacy) return null;
    const template = decryptTemplate(legacy.value, config.MOBILE_PROFILE_STORAGE_KEY);
    return template.Engine === engine ? template : null;
  }

  const legacy = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(LEGACY_SETTING_KEY);
  if (legacy) return decryptTemplate(legacy.value, config.MOBILE_PROFILE_STORAGE_KEY);
  for (const key of Object.values(SETTING_KEYS)) {
    const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(key);
    if (row) return decryptTemplate(row.value, config.MOBILE_PROFILE_STORAGE_KEY);
  }
  return null;
}

function saveTemplate(template) {
  const db = require('../db/database');
  const normalized = validateTemplate(template);
  const settingKey = SETTING_KEYS[normalized.Engine];
  const encrypted = encryptTemplate(normalized, config.MOBILE_PROFILE_STORAGE_KEY);
  db.prepare(`
    INSERT INTO panel_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(settingKey, encrypted);
}

function isConfigured(engine) {
  const db = require('../db/database');
  if (engine && !SETTING_KEYS[engine]) throw new Error('Moteur de profil mobile invalide.');
  if (engine) {
    return !!getTemplate(engine);
  }
  return !!db.prepare(
    `SELECT 1 FROM panel_settings WHERE key IN (?, ?, ?, ?) LIMIT 1`
  ).get(LEGACY_SETTING_KEY, ...Object.values(SETTING_KEYS));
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
  isStorageKeyConfigured,
  defaultTemplate,
  createTemplateFromForm,
  bindXuiClientUuid
};
