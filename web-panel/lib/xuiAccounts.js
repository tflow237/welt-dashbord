const { randomUUID } = require('node:crypto');
const db = require('../db/database');
const config = require('../config');
const quota = require('./quota');
const audit = require('./audit');
const { createXuiApi } = require('./xuiApi');
const { applyTrafficSample } = require('./xuiMetrics');
const { parseQuotaGb, quotaGbToBytes, needsQuotaUnitRepair } = require('./xuiValues');
const mobileIdentity = require('./mobileIdentity');
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const api = createXuiApi({
  baseUrl: config.XUI_API_URL,
  token: config.XUI_API_TOKEN,
  username: config.XUI_API_USERNAME,
  password: config.XUI_API_PASSWORD,
  tlsServerName: config.XUI_API_TLS_SERVER_NAME
});

let lastUsageRefresh = 0;
let usageRefreshPromise = null;

function assertConfigured() {
  const configError = api.getConfigurationError();
  if (configError) throw configError;
  if (!api.isConfigured) {
    throw new Error('Configure XUI_API_URL et un jeton API ou les identifiants admin 3x-ui dans le fichier .env.');
  }
}

function isConfigured() {
  return api.isConfigured;
}

function getConfigurationError() {
  if (api.getConfigurationError()) return api.getConfigurationError().message;
  if (!api.isConfigured) return 'Configure XUI_API_URL et un jeton API ou les identifiants admin 3x-ui dans le fichier .env.';
  return null;
}

function getReseller(resellerId) {
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(resellerId);
  if (!reseller) throw new Error('Revendeur introuvable.');
  return reseller;
}

function getAccount(accountId, resellerId) {
  const account = db.prepare(
    'SELECT * FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(accountId, resellerId);
  if (!account) throw new Error('Compte XUI introuvable.');
  return account;
}

function listAccounts(resellerId) {
  return db.prepare(
    'SELECT * FROM xui_clients WHERE reseller_id = ? AND deleted = 0 ORDER BY created_at DESC'
  ).all(resellerId).map((account) => ({
    ...account,
    inboundIds: JSON.parse(account.inbound_ids_json)
  }));
}

function assertMobileInstallationAvailable(mobileIdHash, ownAccountId = null) {
  if (!mobileIdHash) return;
  if (db.prepare('SELECT id FROM clients WHERE mobile_id_hash = ? AND deleted = 0').get(mobileIdHash)) {
    throw new Error('Cet ID d’installation est déjà associé à un compte.');
  }
  const query = ownAccountId == null
    ? 'SELECT id FROM xui_clients WHERE mobile_id_hash = ? AND deleted = 0'
    : 'SELECT id FROM xui_clients WHERE mobile_id_hash = ? AND deleted = 0 AND id != ?';
  const existing = ownAccountId == null
    ? db.prepare(query).get(mobileIdHash)
    : db.prepare(query).get(mobileIdHash, ownAccountId);
  if (existing) throw new Error('Cet ID d’installation est déjà associé à un compte.');
}

async function listInbounds() {
  assertConfigured();
  const rows = await api.listInbounds();
  if (!Array.isArray(rows)) throw new Error('Réponse 3x-ui invalide : liste des inbounds attendue.');
  return rows;
}

async function listEnabledInbounds() {
  return (await listInbounds()).filter((inbound) => inbound.enable === true);
}

async function refreshUsage({ force = false } = {}) {
  assertConfigured();
  const now = Date.now();
  if (!force && now - lastUsageRefresh < 30000) return;
  if (usageRefreshPromise) return usageRefreshPromise;

  usageRefreshPromise = (async () => {
    const remoteClients = await api.listClients();
    if (!Array.isArray(remoteClients)) {
      throw new Error('Réponse 3x-ui invalide : liste des clients attendue.');
    }

    const remoteByEmail = new Map(
      remoteClients
        .filter((client) => typeof client.email === 'string')
        .map((client) => [client.email.toLowerCase(), client])
    );
    const tracked = db.prepare('SELECT * FROM xui_clients WHERE deleted = 0').all();
    const repairedStatuses = new Map();
    const today = new Date().toISOString().slice(0, 10);
    for (const account of tracked) {
      const remote = remoteByEmail.get(account.email.toLowerCase());
      if (!remote || !needsQuotaUnitRepair(remote.totalGB, account.quota_gb)) continue;

      const trafficSample = applyTrafficSample(account, remote.traffic);
      const currentUsageGb = trafficSample
        ? trafficSample.usageGb
        : (Number(account.usage_gb) || 0);
      let status = account.status;
      const expiredByDate = account.expiry_date && account.expiry_date < today;
      const exhausted = currentUsageGb >= account.quota_gb;
      if (status === 'locked_expired' && !expiredByDate && !exhausted) status = 'active';

      const patch = { totalGB: quotaGbToBytes(account.quota_gb) };
      if (status !== account.status) patch.enable = status === 'active';
      await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), patch);
      if (status !== account.status) {
        db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
      }
      audit.log('system', 'système (XUI)', 'xui_quota_unit_repair',
        `Quota XUI corrigé en octets pour "${account.email}"`, account.reseller_id);
      repairedStatuses.set(account.id, status);
      remote.totalGB = patch.totalGB;
    }

    const updateUsage = db.prepare(`
      UPDATE xui_clients
      SET usage_gb = ?, last_up_bytes = ?, last_down_bytes = ?, status = ?
      WHERE id = ?
    `);
    const updateStatus = db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?');
    const markMissing = db.prepare("UPDATE xui_clients SET status = 'missing_remote' WHERE id = ?");

    const updateMany = db.transaction((rows) => {
      for (const account of rows) {
        const remote = remoteByEmail.get(account.email.toLowerCase());
        if (!remote) {
          markMissing.run(account.id);
          continue;
        }

        const status = repairedStatuses.get(account.id) || (account.status === 'missing_remote'
          ? (remote.enable === false ? 'locked_manual' : 'active')
          : account.status);
        const traffic = remote.traffic;
        if (!traffic || !Number.isFinite(Number(traffic.up)) || !Number.isFinite(Number(traffic.down))) {
          if (status !== account.status) updateStatus.run(status, account.id);
          continue;
        }

        const sample = applyTrafficSample(account, traffic);
        if (!sample) continue;
        updateUsage.run(sample.usageGb, sample.lastUpBytes, sample.lastDownBytes, status, account.id);
      }
    });
    updateMany(tracked);
    lastUsageRefresh = Date.now();
  })();

  try {
    await usageRefreshPromise;
  } finally {
    usageRefreshPromise = null;
  }
}

function parseExpiryDate(value) {
  if (value == null || String(value).trim() === '') return { date: null, timestamp: 0 };
  const date = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Date d’expiration invalide.');
  const timestamp = Date.parse(`${date}T23:59:59.999Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new Error('Date d’expiration invalide.');
  }
  return { date, timestamp };
}

function parseInboundIds(input) {
  const values = [].concat(input || []);
  const ids = [...new Set(values.map((value) => Number(value)))];
  if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('Sélectionne au moins un inbound XUI valide.');
  }
  if (ids.length !== 1) {
    throw new Error('Sélectionne un seul inbound par compte : 3x-ui v2.9.3 impose un identifiant client unique.');
  }
  return ids;
}

function validateEmail(value) {
  const email = String(value || '').trim();
  if (!/^[A-Za-z0-9._@+-]{1,64}$/.test(email)) {
    throw new Error('Identifiant XUI invalide (64 caractères maximum, sans espace).');
  }
  return email;
}

function assertResellerCanUseXui(reseller) {
  if (reseller.status !== 'active') {
    throw new Error('Ton compte revendeur est verrouillé.');
  }
  const allowedProtocols = JSON.parse(reseller.protocols || '[]');
  if (!allowedProtocols.includes('xui')) {
    throw new Error('La gestion des comptes XUI n’est pas activée pour ton compte.');
  }
}

async function createClient(resellerId, input, actor) {
  assertConfigured();
  const reseller = getReseller(resellerId);
  assertResellerCanUseXui(reseller);
  const email = validateEmail(input.email);
  const quotaGb = parseQuotaGb(input.quotaGb);
  const expiry = parseExpiryDate(input.expiryDate);
  const inboundIds = parseInboundIds(input.inboundIds);
  const installationId = mobileIdentity.normalizeInstallationId(input.appInstallationId);
  const mobileIdHash = installationId ? mobileIdentity.hashInstallationId(installationId) : null;
  assertMobileInstallationAvailable(mobileIdHash);
  if (db.prepare('SELECT id FROM xui_clients WHERE email = ? COLLATE NOCASE AND deleted = 0').get(email)) {
    throw new Error('Cet identifiant XUI est déjà géré dans TFLOW.');
  }

  const inbounds = await listEnabledInbounds();
  const enabledIds = new Set(inbounds.map((inbound) => Number(inbound.id)));
  if (inboundIds.some((id) => !enabledIds.has(id))) {
    throw new Error('Un inbound sélectionné est introuvable ou désactivé dans 3x-ui.');
  }
  const inbound = inbounds.find((item) => Number(item.id) === inboundIds[0]);
  const protocol = String(inbound.protocol || '').toLowerCase();
  if (installationId && protocol !== 'vless') {
    throw new Error('Pour lier l’application mobile, sélectionne un inbound VLESS.');
  }

  await refreshUsage();
  quota.assertCanCreateClient(reseller, {
    quotaGb,
    protocols: ['xui'],
    type: 'xui'
  });

  const clientCredential = randomUUID();
  const client = {
    email,
    enable: true,
    totalGB: quotaGbToBytes(quotaGb),
    expiryTime: expiry.timestamp,
    limitIp: 0
  };
  if (protocol === 'trojan' || protocol === 'shadowsocks') client.password = clientCredential;
  else if (protocol === 'hysteria' || protocol === 'hysteria2') client.auth = clientCredential;
  else client.id = clientCredential;

  await api.createClient({ client, inboundIds });

  try {
    const result = db.prepare(`
      INSERT INTO xui_clients (reseller_id, email, inbound_ids_json, quota_gb, expiry_date, mobile_id_hash, status)
      VALUES (?, ?, ?, ?, ?, ?, 'active')
    `).run(reseller.id, email, JSON.stringify(inboundIds), quotaGb, expiry.date, mobileIdHash);
    audit.log(actor.type, actor.name, 'xui_client_create',
      `Création du compte XUI "${email}"`, reseller.id);
    return db.prepare('SELECT * FROM xui_clients WHERE id = ?').get(result.lastInsertRowid);
  } catch (error) {
    try {
      await api.deleteClient(email, inboundIds);
    } catch (cleanupError) {
      throw new Error(`Le compte a été créé dans 3x-ui mais son enregistrement TFLOW a échoué; suppression distante impossible : ${cleanupError.message}`);
    }
    throw new Error(`Impossible d’enregistrer le compte XUI dans TFLOW : ${error.message}`);
  }
}

async function editClient(accountId, resellerId, input, actor) {
  assertConfigured();
  const reseller = getReseller(resellerId);
  assertResellerCanUseXui(reseller);
  const previousAccount = getAccount(accountId, resellerId);
  const installationId = mobileIdentity.normalizeInstallationId(input.appInstallationId);
  let mobileIdHash = previousAccount.mobile_id_hash || null;
  if (input.clearAppInstallationId === 'true') mobileIdHash = null;
  else if (installationId) mobileIdHash = mobileIdentity.hashInstallationId(installationId);
  if (mobileIdHash !== (previousAccount.mobile_id_hash || null)) {
    assertMobileInstallationAvailable(mobileIdHash, previousAccount.id);
  }
  const mobilePublicKey = mobileIdHash === (previousAccount.mobile_id_hash || null)
    ? previousAccount.mobile_public_key
    : null;
  const quotaGb = parseQuotaGb(input.quotaGb);
  const expiry = parseExpiryDate(input.expiryDate);
  await refreshUsage();
  const account = getAccount(accountId, resellerId);
  quota.assertCanCreateClient(reseller, {
    quotaGb,
    protocols: ['xui'],
    type: 'xui',
    excludeXuiAccountId: account.id
  });

  const currentUsage = Number(account.usage_gb) || 0;
  const expiredByQuota = quotaGb != null && currentUsage >= quotaGb;
  const expiredByDate = expiry.date && expiry.date < new Date().toISOString().slice(0, 10);
  let status = account.status;
  if (status === 'locked_expired' && !expiredByQuota && !expiredByDate) status = 'active';
  if (status === 'locked_reseller' && reseller.status === 'active' && !expiredByQuota && !expiredByDate) status = 'active';
  if (expiredByQuota || expiredByDate) status = 'locked_expired';
  const enable = status === 'active';

  await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), {
    totalGB: quotaGbToBytes(quotaGb),
    expiryTime: expiry.timestamp,
    enable
  });
  db.prepare('UPDATE xui_clients SET quota_gb = ?, expiry_date = ?, status = ?, mobile_id_hash = ?, mobile_public_key = ? WHERE id = ?')
    .run(quotaGb, expiry.date, status, mobileIdHash, mobilePublicKey, account.id);
  audit.log(actor.type, actor.name, 'xui_client_edit', `Modification du compte XUI "${account.email}"`, reseller.id);
  return { ...account, quota_gb: quotaGb, expiry_date: expiry.date, status };
}

async function setClientEnabled(accountId, resellerId, enabled, actor) {
  assertConfigured();
  const reseller = getReseller(resellerId);
  await refreshUsage();
  const account = getAccount(accountId, resellerId);
  if (account.status === 'missing_remote') {
    throw new Error('Ce compte n’existe plus dans 3x-ui.');
  }

  let status;
  if (enabled) {
    assertResellerCanUseXui(reseller);
    const expiredByDate = account.expiry_date && account.expiry_date < new Date().toISOString().slice(0, 10);
    const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
    if (expiredByDate || expiredByQuota) {
      throw new Error('Le compte est expiré ou son quota est épuisé; modifie son offre avant de le réactiver.');
    }
    status = 'active';
  } else {
    status = 'locked_manual';
  }

  await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: Boolean(enabled) });
  db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
  audit.log(actor.type, actor.name, enabled ? 'xui_client_unlock' : 'xui_client_lock',
    `${enabled ? 'Réactivation' : 'Verrouillage'} du compte XUI "${account.email}"`, reseller.id);
}

async function deleteClient(accountId, resellerId, actor) {
  let account = getAccount(accountId, resellerId);
  if (account.status !== 'missing_remote') {
    assertConfigured();
    await refreshUsage();
    account = getAccount(accountId, resellerId);
    if (account.status !== 'missing_remote') {
      await api.deleteClient(account.email, JSON.parse(account.inbound_ids_json));
    }
  }
  const usageGb = Number(account.usage_gb) || 0;
  const bankAndDelete = db.transaction(() => {
    if (usageGb > 0) {
      db.prepare('UPDATE resellers SET consumed_quota_gb = consumed_quota_gb + ? WHERE id = ?')
        .run(usageGb, account.reseller_id);
    }
    db.prepare(`
      UPDATE xui_clients SET deleted = 1, deleted_at = datetime('now'), status = 'deleted'
      WHERE id = ?
    `).run(account.id);
  });
  bankAndDelete();
  audit.log(actor.type, actor.name, 'xui_client_delete',
    `Suppression du compte XUI "${account.email}"${usageGb > 0 ? ` (${usageGb.toFixed(3)} Go conservés dans le total revendeur)` : ''}`,
    account.reseller_id);
}

async function getClientLinks(accountId, resellerId) {
  assertConfigured();
  const account = getAccount(accountId, resellerId);
  const links = await api.getClientLinks(account.email);
  if (!Array.isArray(links) || links.some((link) => typeof link !== 'string')) {
    throw new Error('Réponse 3x-ui invalide : liens de connexion attendus.');
  }
  return { email: account.email, links };
}

async function getClientUuid(email) {
  assertConfigured();
  const remoteClients = await api.listClients();
  if (!Array.isArray(remoteClients)) {
    throw new Error('Réponse 3x-ui invalide : liste des clients attendue.');
  }
  const matchingClients = remoteClients.filter((client) =>
    client && typeof client.email === 'string' && client.email.toLowerCase() === email.toLowerCase()
  );
  const uuids = [...new Set(matchingClients
    .map((client) => [client.id, client.uuid].find((uuid) =>
      typeof uuid === 'string' && UUID_PATTERN.test(uuid)
    ))
    .filter(Boolean))];
  if (!uuids.length) {
    const links = await api.getClientLinks(email);
    if (Array.isArray(links)) {
      for (const link of links) {
        const match = typeof link === 'string'
          ? link.match(/^vless:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})@/i)
          : null;
        if (match) uuids.push(match[1]);
      }
    }
  }
  const uniqueUuids = [...new Set(uuids)];
  if (uniqueUuids.length !== 1) {
    const error = new Error(uniqueUuids.length
      ? 'Le compte 3x-ui possède plusieurs UUID différents; impossible de choisir un ID VLESS.'
      : 'Aucun UUID client valide n’a été trouvé pour ce compte 3x-ui.');
    error.status = 503;
    throw error;
  }
  return uniqueUuids[0];
}

async function syncResellerStatus(resellerId, newStatus, actor) {
  const accounts = db.prepare(
    'SELECT * FROM xui_clients WHERE reseller_id = ? AND deleted = 0 AND status != ?'
  ).all(resellerId, 'locked_manual');
  if (accounts.some((account) => account.status !== 'missing_remote')) assertConfigured();
  for (const account of accounts) {
    if (newStatus !== 'active') {
      if (account.status === 'missing_remote') continue;
      await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: false });
      db.prepare("UPDATE xui_clients SET status = 'locked_reseller' WHERE id = ?").run(account.id);
    } else {
      const expiredByDate = account.expiry_date && account.expiry_date < new Date().toISOString().slice(0, 10);
      const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
      const status = expiredByDate || expiredByQuota ? 'locked_expired' : 'active';
      if (account.status === 'missing_remote') continue;
      await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: status === 'active' });
      db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
    }
  }
  audit.log(actor.type, actor.name, 'xui_reseller_sync',
    `Comptes XUI synchronisés après changement de statut du revendeur #${resellerId}`, resellerId);
}

async function runEnforcement() {
  if (!api.isConfigured) return;
  await refreshUsage({ force: true });
  const accounts = db.prepare('SELECT * FROM xui_clients WHERE deleted = 0').all();
  const today = new Date().toISOString().slice(0, 10);
  for (const account of accounts) {
    if (account.status === 'missing_remote' || account.status === 'locked_manual') continue;
    const reseller = db.prepare('SELECT status FROM resellers WHERE id = ?').get(account.reseller_id);
    if (!reseller) continue;

    if (reseller.status !== 'active') {
      if (account.status !== 'locked_reseller') {
        await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: false });
        db.prepare("UPDATE xui_clients SET status = 'locked_reseller' WHERE id = ?").run(account.id);
      }
      continue;
    }

    if (account.status === 'locked_reseller') {
      const expiredByDate = account.expiry_date && account.expiry_date < today;
      const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
      const status = expiredByDate || expiredByQuota ? 'locked_expired' : 'active';
      await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: status === 'active' });
      db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
      continue;
    }

    const expiredByDate = account.expiry_date && account.expiry_date < today;
    const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
    if (account.status === 'active' && (expiredByDate || expiredByQuota)) {
      await api.updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: false });
      db.prepare("UPDATE xui_clients SET status = 'locked_expired' WHERE id = ?").run(account.id);
      audit.log('system', 'système (XUI)', 'xui_client_expire',
        `Compte XUI "${account.email}" suspendu (${expiredByDate ? 'expiration' : 'quota atteint'})`, account.reseller_id);
    }
  }
}

async function deleteAllForReseller(resellerId) {
  const accounts = db.prepare('SELECT * FROM xui_clients WHERE reseller_id = ? AND deleted = 0').all(resellerId);
  if (accounts.some((account) => account.status !== 'missing_remote')) assertConfigured();
  for (const account of accounts) {
    if (account.status !== 'missing_remote') {
      await api.deleteClient(account.email, JSON.parse(account.inbound_ids_json));
    }
  }
  db.prepare('DELETE FROM xui_clients WHERE reseller_id = ?').run(resellerId);
}

function countManagedClientsForInbound(inboundId) {
  const rows = db.prepare('SELECT inbound_ids_json FROM xui_clients WHERE deleted = 0').all();
  return rows.filter((row) => JSON.parse(row.inbound_ids_json).includes(Number(inboundId))).length;
}

function countManagedClients() {
  return db.prepare('SELECT COUNT(*) AS count FROM xui_clients WHERE deleted = 0').get().count;
}

module.exports = {
  api,
  isConfigured,
  getConfigurationError,
  listInbounds,
  listEnabledInbounds,
  listAccounts,
  refreshUsage,
  createClient,
  editClient,
  setClientEnabled,
  deleteClient,
  getClientLinks,
  syncResellerStatus,
  runEnforcement,
  deleteAllForReseller,
  countManagedClientsForInbound,
  countManagedClients,
  getManagedClientCount: countManagedClients,
  getClientUuid
};
