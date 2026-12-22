const crypto = require('crypto');
const config = require('../config');

const LEGACY_SETTING_KEY = 'mobile_profile_v1';
const SETTING_KEYS = {
  ssh: 'mobile_profile_ssh_v1',
  xray: 'mobile_profile_xray_v1',
  v2ray1: 'mobile_profile_v2ray_v1',
  v2ray2: 'mobile_profile_v2ray2_v1',
  v2ray3: 'mobile_profile_v2ray3_v1'
};
const MAX_PANEL_PROFILE_INDEX = 32;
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
    const coreConfig = parseCoreConfigTemplate(normalized.CoreConfig);
    if (!coreConfig || typeof coreConfig !== 'object' || Array.isArray(coreConfig)
      || !Array.isArray(coreConfig.outbounds) || coreConfig.outbounds.length === 0) {
      throw new Error('La configuration doit contenir au moins un outbound.');
    }
    if (!hasVlessUser(coreConfig)) {
      throw new Error('La configuration doit contenir un utilisateur VLESS dont l’ID sera fourni par le compte 3x-ui associé.');
    }
  }
  return JSON.parse(JSON.stringify(normalized));
}

function parseCoreConfigTemplate(value) {
  if (/^vless:\/\//i.test(value.trim())) return vlessLinkToCoreConfig(value.trim());
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('CoreConfig doit être un JSON valide ou une URL vless://.');
  }
}

function vlessLinkToCoreConfig(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('URL VLESS invalide.');
  }
  if (url.protocol !== 'vless:' || url.password || !url.hostname) {
    throw new Error('URL VLESS invalide : vérifie le protocole et le serveur.');
  }
  let userId;
  try {
    userId = decodeURIComponent(url.username);
  } catch {
    throw new Error('URL VLESS invalide : identifiant client mal encodé.');
  }
  if (!userId || userId.length > 128) {
    throw new Error('URL VLESS invalide : identifiant client manquant ou trop long.');
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('URL VLESS invalide : le port du serveur est requis.');
  }

  const params = url.searchParams;
  const network = (params.get('type') || 'tcp').toLowerCase();
  if (!['tcp', 'ws', 'grpc', 'h2', 'http'].includes(network)) {
    throw new Error(`Réseau VLESS non pris en charge : ${network}.`);
  }
  const security = (params.get('security') || 'none').toLowerCase();
  if (!['none', 'tls', 'reality'].includes(security)) {
    throw new Error(`Sécurité VLESS non prise en charge : ${security}.`);
  }

  const user = {
    id: userId,
    encryption: params.get('encryption') || 'none',
    level: 0
  };
  const flow = params.get('flow');
  if (flow) user.flow = flow;
  const streamSettings = { network: network === 'h2' ? 'http' : network, security };
  if (network === 'ws') {
    const wsSettings = { path: params.get('path') || '/' };
    const host = params.get('host');
    if (host) wsSettings.headers = { Host: host };
    streamSettings.wsSettings = wsSettings;
  } else if (network === 'grpc') {
    streamSettings.grpcSettings = {
      serviceName: params.get('serviceName') || (params.get('path') || '').replace(/^\/+/, '')
    };
  } else if (network === 'h2' || network === 'http') {
    const httpSettings = { path: params.get('path') || '/' };
    const hosts = (params.get('host') || '').split(',').map((host) => host.trim()).filter(Boolean);
    if (hosts.length) httpSettings.host = hosts;
    streamSettings.httpSettings = httpSettings;
  }

  const serverName = params.get('sni') || '';
  const fingerprint = params.get('fp') || '';
  if (security === 'tls') {
    const tlsSettings = {};
    if (serverName) tlsSettings.serverName = serverName;
    if (fingerprint) tlsSettings.fingerprint = fingerprint;
    const insecure = params.get('allowInsecure') || params.get('insecure');
    if (insecure != null) tlsSettings.allowInsecure = ['1', 'true'].includes(insecure.toLowerCase());
    const alpn = params.get('alpn');
    if (alpn) tlsSettings.alpn = alpn.split(',').map((item) => item.trim()).filter(Boolean);
    streamSettings.tlsSettings = tlsSettings;
  } else if (security === 'reality') {
    const realitySettings = {};
    if (serverName) realitySettings.serverName = serverName;
    if (fingerprint) realitySettings.fingerprint = fingerprint;
    if (params.get('pbk')) realitySettings.publicKey = params.get('pbk');
    if (params.get('sid')) realitySettings.shortId = params.get('sid');
    if (params.get('spx')) realitySettings.spiderX = params.get('spx');
    streamSettings.realitySettings = realitySettings;
  }

  return {
    outbounds: [{
      tag: 'proxy',
      protocol: 'vless',
      settings: {
        vnext: [{
          address: url.hostname,
          port,
          users: [user]
        }]
      },
      streamSettings
    }]
  };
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
  validateXuiClientUuid(clientUuid);
  const coreConfig = parseCoreConfigTemplate(coreConfigText);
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

function validateXuiClientUuid(clientUuid) {
  if (typeof clientUuid !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientUuid)) {
    throw new Error('3x-ui n’a pas fourni un UUID client valide.');
  }
}

function bindXuiClientUuidInVlessUri(vlessUri, clientUuid) {
  validateXuiClientUuid(clientUuid);
  let parsed;
  try {
    parsed = new URL(vlessUri);
  } catch {
    throw new Error('URL VLESS invalide.');
  }
  if (parsed.protocol !== 'vless:' || !parsed.hostname || !parsed.username) {
    throw new Error('URL VLESS invalide : identifiant client manquant.');
  }
  const authorityStart = vlessUri.indexOf('//') + 2;
  const userInfoEnd = vlessUri.indexOf('@', authorityStart);
  if (authorityStart < 2 || userInfoEnd <= authorityStart) {
    throw new Error('URL VLESS invalide : identifiant client manquant.');
  }
  return `${vlessUri.slice(0, authorityStart)}${clientUuid}${vlessUri.slice(userInfoEnd)}`;
}

function getBoundXuiProfileConfig(slotValue, clientUuid) {
  const slot = normalizeSlot(slotValue);
  if (!slot || slot === 'ssh') throw new Error('Emplacement de profil mobile XRAY ou V2RAY requis.');
  const template = getTemplate(slot);
  if (!template) throw new Error(`Le profil mobile ${slot.toUpperCase()} n’est pas configuré par l’administrateur.`);
  const engine = engineForSlot(slot);
  if (template.Engine !== engine) {
    throw new Error(`Le profil ${slot.toUpperCase()} configuré ne correspond pas au moteur ${engine}.`);
  }
  if (/^vless:\/\//i.test(template.CoreConfig.trim())) {
    return bindXuiClientUuidInVlessUri(template.CoreConfig.trim(), clientUuid);
  }
  return bindXuiClientUuid(template.CoreConfig, clientUuid);
}

function defaultTemplate(engine = DEFAULT_TEMPLATE.Engine) {
  return { ...DEFAULT_TEMPLATE, Engine: engine };
}

function normalizeSlot(value) {
  const slot = String(value || '').toLowerCase();
  if (slot === 'xray') return 'xray1';
  if (slot === 'v2ray') return 'v2ray1';
  const match = /^(xray|v2ray)(\d+)$/.exec(slot);
  if (!match) return slot === 'ssh' ? slot : null;
  const index = Number(match[2]);
  if (!Number.isInteger(index) || index < 1 || index > MAX_PANEL_PROFILE_INDEX) return null;
  return `${match[1]}${index}`;
}

function engineForSlot(value) {
  const slot = normalizeSlot(value);
  if (slot === 'ssh') return 'ssh';
  if (slot && slot.startsWith('xray')) return 'xray';
  if (slot && slot.startsWith('v2ray')) return 'v2ray';
  return null;
}

function settingKeyForSlot(slot) {
  if (slot === 'xray1') return SETTING_KEYS.xray;
  return SETTING_KEYS[slot] || `mobile_profile_${slot}_v1`;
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

function getTemplate(slotValue) {
  const db = require('../db/database');
  const slot = slotValue == null ? null : normalizeSlot(slotValue);
  if (slotValue != null && !slot) throw new Error('Emplacement de profil mobile invalide.');
  if (slot) {
    const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(settingKeyForSlot(slot));
    if (row) return decryptTemplate(row.value, config.MOBILE_PROFILE_STORAGE_KEY);
    if (slot !== 'ssh' && slot !== 'xray1' && slot !== 'v2ray1') return null;
    const legacy = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(LEGACY_SETTING_KEY);
    if (!legacy) return null;
    const template = decryptTemplate(legacy.value, config.MOBILE_PROFILE_STORAGE_KEY);
    return template.Engine === engineForSlot(slot) ? template : null;
  }

  const legacy = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(LEGACY_SETTING_KEY);
  if (legacy) return decryptTemplate(legacy.value, config.MOBILE_PROFILE_STORAGE_KEY);
  for (const key of Object.values(SETTING_KEYS)) {
    const row = db.prepare('SELECT value FROM panel_settings WHERE key = ?').get(key);
    if (row) return decryptTemplate(row.value, config.MOBILE_PROFILE_STORAGE_KEY);
  }
  const dynamic = db.prepare(`
    SELECT value FROM panel_settings
    WHERE key GLOB 'mobile_profile_xray[0-9]*_v1'
      OR key GLOB 'mobile_profile_v2ray[0-9]*_v1'
    ORDER BY key
  `).all();
  if (dynamic.length) return decryptTemplate(dynamic[0].value, config.MOBILE_PROFILE_STORAGE_KEY);
  return null;
}

function saveTemplate(template, slotValue = template && template.Engine) {
  const db = require('../db/database');
  const normalized = validateTemplate(template);
  const slot = normalizeSlot(slotValue);
  if (!slot) throw new Error('Emplacement de profil mobile invalide.');
  const engine = engineForSlot(slot);
  if (normalized.Engine !== engine) {
    throw new Error(`Le profil ${slot.toUpperCase()} doit utiliser le moteur ${engine}.`);
  }
  const settingKey = settingKeyForSlot(slot);
  const encrypted = encryptTemplate(normalized, config.MOBILE_PROFILE_STORAGE_KEY);
  db.prepare(`
    INSERT INTO panel_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(settingKey, encrypted);
}

function isConfigured(slotValue) {
  try {
    const db = require('../db/database');
    const slot = slotValue == null ? null : normalizeSlot(slotValue);
    if (slotValue != null && !slot) throw new Error('Emplacement de profil mobile invalide.');
    if (slot) {
      return !!getTemplate(slot);
    }
    return !!db.prepare(
      `SELECT 1 FROM panel_settings
       WHERE key IN (?, ?, ?, ?, ?, ?)
         OR key GLOB 'mobile_profile_xray[0-9]*_v1'
         OR key GLOB 'mobile_profile_v2ray[0-9]*_v1'
       LIMIT 1`
    ).get(LEGACY_SETTING_KEY, ...Object.values(SETTING_KEYS));
  } catch {
    return false;
  }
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
  normalizeSlot,
  engineForSlot,
  createTemplateFromForm,
  bindXuiClientUuid,
  bindXuiClientUuidInVlessUri,
  getBoundXuiProfileConfig,
  parseCoreConfigTemplate,
  vlessLinkToCoreConfig
};
