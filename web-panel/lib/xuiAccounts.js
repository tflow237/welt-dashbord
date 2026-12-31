const { randomUUID } = require('node:crypto');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const config = require('../config');
const usageShare = require('./usageShare');
const quota = require('./quota');
const audit = require('./audit');
const { createXuiPanels, readPanelConfigs } = require('./xuiPanels');
const xuiPanelStore = require('./xuiPanelStore');
const xuiInboundMobileProfiles = require('./xuiInboundMobileProfiles');
const { createXuiApi } = require('./xuiApi');
const { applyTrafficSample } = require('./xuiMetrics');
const {
  parseQuotaGb,
  quotaGbToBytes,
  quotaBytesToGb,
  needsQuotaUnitRepair
} = require('./xuiValues');
const mobileIdentity = require('./mobileIdentity');
const mobileProfileStore = require('./mobileProfileStore');
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const panels = createXuiPanels(config, createXuiApi, () => xuiPanelStore.getStoredPanelConfigs());
const api = panels.getDefaultApi();

const lastUsageRefreshByPanel = new Map();
const usageRefreshPromisesByPanel = new Map();
const onlineClientRefreshes = new Map();
const cachedOnlineEmails = new Map();
const ONLINE_CLIENT_CACHE_MS = 5000;

function getPanelId(reseller) {
  return String(reseller && reseller.xui_panel_id || 'default');
}

function apiForAccount(account) {
  const reseller = db.prepare('SELECT xui_panel_id FROM resellers WHERE id = ?').get(account.reseller_id);
  return panels.getApi(account.panel_id || getPanelId(reseller));
}

function assertConfigured(panelId = 'default') {
  const panelApi = panels.getApi(panelId);
  const configError = panelApi.getConfigurationError();
  if (configError) throw configError;
  if (!panelApi.isConfigured) {
    throw new Error(panels.getConfigurationError(panelId));
  }
}

function isConfigured(panelId = 'default') {
  return panels.isConfigured(panelId);
}

function getConfigurationError(panelId = 'default') {
  return panels.getConfigurationError(panelId);
}

function listPanels() {
  return panels.listPanels();
}

function getApi(panelId = 'default') {
  return panels.getApi(panelId);
}

function getPanelSettings(panelId = 'default') {
  let current = null;
  try {
    current = panels.getPanelConfig(panelId);
  } catch {
    current = null;
  }
  current = current || (panelId === 'default' ? {
    id: 'default',
    name: '3x-ui',
    url: config.XUI_API_URL,
    allowedHosts: config.XUI_API_ALLOWED_HOSTS,
    token: config.XUI_API_TOKEN,
    username: config.XUI_API_USERNAME,
    password: config.XUI_API_PASSWORD,
    tlsServerName: config.XUI_API_TLS_SERVER_NAME
  } : { id: panelId, name: '', url: '', allowedHosts: [], token: '', username: '', password: '', tlsServerName: '' });
  return {
    id: current.id || panelId,
    name: current.name || '',
    url: current.url || '',
    allowedHosts: Array.isArray(current.allowedHosts)
      ? current.allowedHosts.join(', ')
      : current.allowedHosts || '',
    tlsServerName: current.tlsServerName || '',
    username: current.username || '',
    hasToken: Boolean(current.token),
    hasPassword: Boolean(current.password),
    configured: Boolean(current.url)
  };
}

function getDefaultPanelSettings() {
  return getPanelSettings('default');
}

async function savePanelSettings(input, actor) {
  const panelId = String(input.panelId || 'default').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(panelId)) {
    throw new Error('L’identifiant du panel doit contenir 1 à 32 caractères minuscules, chiffres, tirets ou underscores.');
  }
  const current = (() => {
    try {
      return panels.getPanelConfig(panelId);
    } catch {
      return null;
    }
  })() || {};
  const name = String(input.name || current.name || '').trim();
  if (!name || name.length > 80) {
    throw new Error('Le nom du panel doit contenir de 1 à 80 caractères.');
  }
  const url = String(input.url || '').trim();
  const allowedHosts = String(input.allowedHosts || '')
    .split(',').map((host) => host.trim()).filter(Boolean);
  const tlsServerName = String(input.tlsServerName || '').trim();
  const username = String(input.username || '').trim();
  const clearToken = input.clearToken === 'true';
  const clearPassword = input.clearPassword === 'true';
  const tokenInput = String(input.token || '').trim();
  const passwordInput = String(input.password || '');
  if (url.length > 2048 || username.length > 256 || tokenInput.length > 4096
    || passwordInput.length > 4096 || tlsServerName.length > 253
    || allowedHosts.some((host) => host.length > 253)) {
    throw new Error('Un champ de configuration 3x-ui dépasse la longueur autorisée.');
  }

  const settings = {
    id: panelId,
    name,
    url,
    allowedHosts,
    token: tokenInput || (clearToken ? '' : current.token || ''),
    username,
    password: passwordInput || (clearPassword ? '' : current.password || ''),
    tlsServerName
  };
  readPanelConfigs(config, [settings]);
  const testApi = createXuiApi({
    baseUrl: settings.url,
    allowedHosts: settings.allowedHosts,
    token: settings.token,
    username: settings.username,
    password: settings.password,
    tlsServerName: settings.tlsServerName
  });
  const configurationError = testApi.getConfigurationError();
  if (configurationError) throw configurationError;
  if (!testApi.isConfigured) {
    throw new Error('Configure un jeton API ou un nom d’utilisateur avec mot de passe.');
  }
  const inbounds = await testApi.listInbounds();
  if (!Array.isArray(inbounds)) {
    throw new Error('Connexion établie, mais 3x-ui a renvoyé une liste d’inbounds invalide.');
  }

  xuiPanelStore.savePanelConfig(settings);
  panels.reload();
  lastUsageRefreshByPanel.delete(panelId);
  cachedOnlineEmails.delete(panelId);
  onlineClientRefreshes.delete(panelId);
  audit.log(actor.type, actor.name, 'xui_panel_configure',
    `Configuration du panel 3x-ui "${panelId}" mise à jour depuis l’interface web`, null);

  const trackedCount = db.prepare(
    'SELECT COUNT(*) AS count FROM xui_clients WHERE panel_id = ? AND deleted = 0'
  ).get(panelId).count;
  if (trackedCount > 0) {
    try {
      await refreshUsage({ force: true, panelId });
    } catch (error) {
      throw new Error(`Connexion enregistrée, mais la synchronisation du trafic a échoué : ${error.message}`);
    }
  }
  return { inboundCount: inbounds.length, synced: trackedCount > 0 };
}

async function saveDefaultPanelSettings(input, actor) {
  return savePanelSettings({ ...input, panelId: 'default', name: input.name || '3x-ui' }, actor);
}

function isAnyConfigured() {
  return panels.listPanels().some((panel) => panel.configured);
}

async function getOnlineEmails(panelId = 'default') {
  assertConfigured(panelId);
  const cachedAt = cachedOnlineEmails.get(panelId);
  if (cachedAt && Date.now() - cachedAt.at < ONLINE_CLIENT_CACHE_MS) {
    return new Set(cachedAt.emails);
  }
  const currentRefresh = onlineClientRefreshes.get(panelId);
  if (currentRefresh) {
    const emails = await currentRefresh;
    return new Set(emails);
  }

  const refresh = panels.getApi(panelId).listOnlineClients()
    .then((emails) => {
      cachedOnlineEmails.set(panelId, { at: Date.now(), emails: new Set(emails) });
      return [...emails];
    })
    .finally(() => {
      onlineClientRefreshes.delete(panelId);
    });
  onlineClientRefreshes.set(panelId, refresh);
  return new Set(await refresh);
}

async function getOnlineEmailsByPanel(panelIds) {
  const ids = panelIds || db.prepare(
    'SELECT DISTINCT panel_id FROM xui_clients WHERE deleted = 0'
  ).all().map((row) => row.panel_id);
  const uniqueIds = [...new Set(ids.map((id) => String(id || 'default')))];
  const entries = await Promise.all(uniqueIds.map(async (id) => [id, await getOnlineEmails(id)]));
  return new Map(entries);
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

async function listInbounds(panelId = 'default') {
  assertConfigured(panelId);
  const rows = await panels.getApi(panelId).listInbounds();
  if (!Array.isArray(rows)) throw new Error('Réponse 3x-ui invalide : liste des inbounds attendue.');
  return rows;
}

async function listEnabledInbounds(panelId = 'default') {
  return (await listInbounds(panelId)).filter((inbound) => inbound.enable === true);
}

async function listEnabledVlessInbounds(panelId = 'default') {
  return (await listEnabledInbounds(panelId)).filter((inbound) =>
    String(inbound.protocol || '').toLowerCase() === 'vless'
  );
}

function getInboundMobileProfileSlots(panelId = 'default') {
  return xuiInboundMobileProfiles.listForPanel(panelId);
}

function getPanelMobileProfileSlots(panelId = 'default') {
  const panel = panels.listPanels().find((item) => item.id === String(panelId || 'default'));
  if (!panel) return [];
  return [`xray${panel.profileIndex}`, `v2ray${panel.profileIndex}`];
}

function getMobileProfileSlotsForAccount(account) {
  return xuiInboundMobileProfiles.getSlotsForAccount(account);
}

function getMobileProfileSlotForAccount(account, engine) {
  return xuiInboundMobileProfiles.getSlotForAccount(account, engine);
}

function setInboundMobileProfileSlots(panelId, inboundId, profileSlots) {
  return xuiInboundMobileProfiles.setForInbound(panelId, inboundId, profileSlots);
}

function getAllowedInboundIds(reseller) {
  let ids;
  try {
    ids = JSON.parse(reseller.allowed_inbound_ids_json || '[]');
  } catch {
    throw new Error('La liste des inbounds autorisés du revendeur est invalide.');
  }
  if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) < 1)) {
    throw new Error('La liste des inbounds autorisés du revendeur est invalide.');
  }
  return [...new Set(ids.map(Number))];
}

function getAllowedMobileProfiles(reseller) {
  let profiles;
  try {
    profiles = JSON.parse(reseller.mobile_profiles_json || '[]');
  } catch {
    throw new Error('La liste des profils mobiles autorisés du revendeur est invalide.');
  }
  if (!Array.isArray(profiles)) {
    throw new Error('La liste des profils mobiles autorisés du revendeur est invalide.');
  }
  const allowed = new Set(['ssh', 'xray', 'v2ray']);
  const normalized = [...new Set(profiles.filter((profile) => allowed.has(profile)))];
  return normalized;
}

function expiryDateFromXui(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new Error('Date d’expiration invalide reçue de 3x-ui.');
  return date.toISOString().slice(0, 10);
}

function getResellerImportPreview(panelId = 'default', nameOverrides = {}) {
  assertConfigured(panelId);
  const panelApi = panels.getApi(panelId);
  return panelApi.listClients().then((remoteClients) => {
    if (!Array.isArray(remoteClients)) throw new Error('Réponse 3x-ui invalide : liste des clients attendue.');
    const groups = new Map();
    const inboundById = new Map();
    const enabledVlessInbounds = new Set();
    return panelApi.listInbounds().then((inbounds) => {
      for (const inbound of inbounds) {
        const inboundId = Number(inbound.id);
        inboundById.set(inboundId, inbound);
        if (inbound.enable === true && String(inbound.protocol || '').toLowerCase() === 'vless') {
          enabledVlessInbounds.add(inboundId);
        }
      }

      for (const client of remoteClients) {
        if (String(client.protocol || '').toLowerCase() !== 'vless') continue;
        const comment = typeof client.comment === 'string' ? client.comment : '';
        if (!comment.trim()) continue;
        if (!groups.has(comment)) groups.set(comment, { username: comment, clients: [], inboundIds: [], errors: [] });
        const group = groups.get(comment);
        group.clients.push(client);
        const inboundId = Number(client.inboundId);
        if (!Number.isSafeInteger(inboundId) || inboundId < 1 || !enabledVlessInbounds.has(inboundId)) {
          group.errors.push(`Le compte ${client.email || '(sans identifiant)'} utilise un inbound absent, désactivé ou non-VLESS.`);
        } else if (!group.inboundIds.includes(inboundId)) {
          group.inboundIds.push(inboundId);
        }
        try {
          validateImportedClientId(client.email);
        } catch (error) {
          group.errors.push(error.message);
        }
        if (!client.uuid || !UUID_PATTERN.test(String(client.uuid))) {
          group.errors.push(`UUID absent ou invalide pour ${client.email || 'un client'}.`);
        }
        const totalBytes = Number(client.totalGB);
        if (!Number.isFinite(totalBytes) || totalBytes < 0) {
          group.errors.push(`Quota invalide pour ${client.email || 'un client'}.`);
        }
        try {
          expiryDateFromXui(client.expiryTime);
        } catch (error) {
          group.errors.push(error.message);
        }
        const trafficUp = Number(client.traffic && client.traffic.up);
        const trafficDown = Number(client.traffic && client.traffic.down);
        if (!Number.isSafeInteger(trafficUp) || trafficUp < 0
          || !Number.isSafeInteger(trafficDown) || trafficDown < 0) {
          group.errors.push(`Compteurs de trafic invalides pour ${client.email || 'un client'}.`);
        }
      }

      const trackedByEmail = new Map(
        db.prepare(`SELECT email, reseller_id, quota_gb, usage_gb
                    FROM xui_clients WHERE panel_id = ? AND deleted = 0`)
          .all(panelId).map((account) => [account.email.toLowerCase(), account])
      );
      const resellers = db.prepare('SELECT id, username, protocols, mobile_profiles_json, data_quota_gb, max_users, xui_panel_id FROM resellers').all();
      const exactResellerByUsername = new Map(resellers.map((reseller) => [reseller.username, reseller]));
      const foldedResellerNames = new Map(resellers.map((reseller) => [reseller.username.toLowerCase(), reseller]));

      return [...groups.values()].map((group) => {
        const emailCounts = new Map();
        for (const client of group.clients) {
          if (typeof client.email !== 'string') continue;
          const key = client.email.toLowerCase();
          emailCounts.set(key, (emailCounts.get(key) || 0) + 1);
        }
        for (const [email, count] of emailCounts) {
          if (count > 1) group.errors.push(`Le compte ${email} apparaît dans plusieurs inbounds et ne peut pas être importé comme un seul compte.`);
        }

        const targetUsername = Object.prototype.hasOwnProperty.call(nameOverrides, group.username)
          ? nameOverrides[group.username]
          : group.username;
        const nameErrors = [];
        const exactReseller = typeof targetUsername === 'string'
          ? exactResellerByUsername.get(targetUsername) || null
          : null;
        const foldedReseller = typeof targetUsername === 'string'
          ? foldedResellerNames.get(targetUsername.toLowerCase()) || null
          : null;
        if (typeof targetUsername !== 'string' || !/^[\p{L}\p{N}_. -]{1,64}$/u.test(targetUsername)) {
          nameErrors.push('Le nom TFLOW doit contenir 1 à 64 lettres, chiffres, espaces, points, tirets ou tirets bas.');
        }
        if (typeof targetUsername === 'string' && targetUsername !== targetUsername.trim()) {
          nameErrors.push('Le nom TFLOW ne peut pas commencer ou finir par un espace.');
        }
        if (!exactReseller && foldedReseller) {
          nameErrors.push(`Collision de nom avec le revendeur existant "${foldedReseller.username}".`);
        }

        const existingIds = new Set(group.inboundIds);
        const newClients = [];
        const clientSummaries = [];
        for (const client of group.clients) {
          const tracked = typeof client.email === 'string' && trackedByEmail.get(client.email.toLowerCase());
          const bytes = Number(client.totalGB) || 0;
          const remoteQuotaGb = tracked && needsQuotaUnitRepair(client.totalGB, tracked.quota_gb)
            ? tracked.quota_gb
            : bytes > 0 ? bytes / (1024 ** 3) : null;
          const trafficUp = Number(client.traffic && client.traffic.up);
          const trafficDown = Number(client.traffic && client.traffic.down);
          const remoteUsageGb = Number.isSafeInteger(trafficUp) && trafficUp >= 0
            && Number.isSafeInteger(trafficDown) && trafficDown >= 0
            ? (trafficUp + trafficDown) / (1024 ** 3)
            : null;
          const quotaMismatch = Boolean(tracked)
            && (tracked.quota_gb == null ? null : Number(tracked.quota_gb)) !== remoteQuotaGb;
          const usageMismatch = Boolean(tracked) && remoteUsageGb != null
            && Math.abs((Number(tracked.usage_gb) || 0) - remoteUsageGb) > 1e-6;
          clientSummaries.push({
            email: client.email,
            quotaGb: remoteQuotaGb,
            usageGb: remoteUsageGb,
            tflowQuotaGb: tracked && tracked.quota_gb != null ? Number(tracked.quota_gb) : null,
            tflowUsageGb: tracked ? Number(tracked.usage_gb) || 0 : null,
            isTracked: Boolean(tracked),
            quotaMismatch,
            usageMismatch,
            expiryDate: expiryDateFromXui(client.expiryTime),
            state: !tracked
              ? 'À importer'
              : exactReseller && tracked.reseller_id === exactReseller.id
                ? 'Déjà géré par ce revendeur'
                : 'Conflit : déjà géré ailleurs'
          });
          if (!tracked) {
            newClients.push(client);
          } else if (!exactReseller || tracked.reseller_id !== exactReseller.id) {
            group.errors.push(`Le compte ${client.email} est déjà géré par un autre revendeur.`);
          }
        }

        if (exactReseller) {
          if (getPanelId(exactReseller) !== panelId) {
            nameErrors.push(`Le revendeur "${exactReseller.username}" est attribué à un autre panel XUI.`);
          }
          const protocols = JSON.parse(exactReseller.protocols || '[]');
          if (!protocols.includes('xui')) {
            nameErrors.push(`Le revendeur "${exactReseller.username}" n’a pas accès au protocole XUI.`);
          }
          const stats = quota.getResellerStats(exactReseller);
          const activeCount = stats.activeClientCount || 0;
          if (activeCount + newClients.length > exactReseller.max_users) {
            nameErrors.push(`La limite utilisateurs de "${exactReseller.username}" est insuffisante pour importer les comptes.`);
          }
          const importedQuota = newClients.reduce((sum, client) => {
            const bytes = Number(client.totalGB) || 0;
            return sum + (bytes > 0 ? bytes / (1024 ** 3) : 0);
          }, 0);
          const hasUnlimitedAccount = newClients.some((client) => !(Number(client.totalGB) > 0));
          if (exactReseller.data_quota_gb != null
            && (hasUnlimitedAccount || stats.totalCommittedGb + importedQuota > exactReseller.data_quota_gb)) {
            nameErrors.push(`Le quota total de "${exactReseller.username}" est insuffisant pour importer les comptes.`);
          }
        }

        group.errors = [...new Set(group.errors)];
        const errors = [...new Set([...group.errors, ...nameErrors])];
        return {
          ...group,
          targetUsername: typeof targetUsername === 'string' ? targetUsername : '',
          clientSummaries,
          inboundLabels: [...existingIds].map((id) => {
            const inbound = inboundById.get(id);
            return `${inbound ? (inbound.remark || inbound.tag || 'VLESS') : 'VLESS'} :${inbound ? inbound.port : id}`;
          }),
          existingReseller: exactReseller ? exactReseller.username : null,
          newClientCount: newClients.length,
          errors,
          canRename: group.errors.length === 0 && nameErrors.length > 0 && newClients.length > 0,
          canImport: errors.length === 0 && (exactReseller ? true : newClients.length > 0)
        };
      });
    });
  });
}

async function getPanelSyncPreview(panelId = 'default') {
  assertConfigured(panelId);
  const remoteClients = await panels.getApi(panelId).listClients();
  if (!Array.isArray(remoteClients)) throw new Error('Réponse 3x-ui invalide : liste des clients attendue.');

  const remoteByEmail = new Map(
    remoteClients
      .filter((client) => typeof client.email === 'string')
      .map((client) => [client.email.toLowerCase(), client])
  );
  const tracked = db.prepare(`
    SELECT x.email, x.reseller_id, x.quota_gb, x.usage_gb, r.username AS reseller_username
    FROM xui_clients x
    LEFT JOIN resellers r ON r.id = x.reseller_id
    WHERE x.panel_id = ? AND x.deleted = 0
    ORDER BY r.username, x.email
  `).all(panelId);

  const accounts = tracked.map((account) => {
    const remote = remoteByEmail.get(account.email.toLowerCase());
    if (!remote) {
      return {
        ...account,
        remoteFound: false,
        quotaGb: null,
        usageGb: null,
        quotaMismatch: false,
        usageMismatch: false
      };
    }

    const rawQuotaBytes = Number(remote.totalGB);
    const quotaGb = needsQuotaUnitRepair(remote.totalGB, account.quota_gb)
      ? account.quota_gb
      : quotaBytesToGb(rawQuotaBytes);
    const up = Number(remote.traffic && remote.traffic.up);
    const down = Number(remote.traffic && remote.traffic.down);
    const usageGb = Number.isSafeInteger(up) && up >= 0 && Number.isSafeInteger(down) && down >= 0
      ? (up + down) / (1024 ** 3)
      : null;
    const localQuotaGb = account.quota_gb == null ? null : Number(account.quota_gb);
    const quotaMismatch = localQuotaGb !== quotaGb;
    const usageMismatch = usageGb != null
      && Math.abs((Number(account.usage_gb) || 0) - usageGb) > 1e-6;

    return {
      ...account,
      remoteFound: true,
      quotaGb,
      usageGb,
      quotaMismatch,
      usageMismatch
    };
  });
  const differences = accounts.filter((account) =>
    account.remoteFound && (account.quotaMismatch || account.usageMismatch)
  );

  return {
    accounts,
    differences,
    matchedCount: accounts.filter((account) => account.remoteFound).length,
    missingCount: accounts.filter((account) => !account.remoteFound).length,
    usageUnavailableCount: accounts.filter((account) => account.remoteFound && account.usageGb == null).length,
    quotaMismatchCount: differences.filter((account) => account.quotaMismatch).length,
    usageMismatchCount: differences.filter((account) => account.usageMismatch).length
  };
}

async function importResellersByComment(comments, actor, panelId = 'default', nameOverrides = {}) {
  const selected = [...new Set([].concat(comments || []).filter((value) => typeof value === 'string'))];
  if (!selected.length) throw new Error('Sélectionne au moins un commentaire à importer.');
  if (!nameOverrides || typeof nameOverrides !== 'object' || Array.isArray(nameOverrides)) {
    throw new Error('Les noms de revendeurs soumis sont invalides.');
  }
  const preview = await getResellerImportPreview(panelId, nameOverrides);
  const byUsername = new Map(preview.map((group) => [group.username, group]));
  const selectedGroups = selected.map((username) => byUsername.get(username));
  if (selectedGroups.some((group) => !group)) {
    throw new Error('La liste des commentaires a changé depuis l’aperçu. Recharge la prévisualisation.');
  }
  if (Object.keys(nameOverrides).some((username) => !byUsername.has(username))) {
    throw new Error('La liste des commentaires a changé depuis l’aperçu. Recharge la prévisualisation.');
  }
  if (new Set(selected.map((username) => username.toLowerCase())).size !== selected.length) {
    throw new Error('Les commentaires sélectionnés ne diffèrent que par la casse. Importe-les séparément pour éviter deux noms de revendeur ambigus.');
  }
  if (new Set(selectedGroups.map((group) => group.targetUsername.toLowerCase())).size !== selectedGroups.length) {
    throw new Error('Chaque groupe sélectionné doit avoir un nom TFLOW différent, sans tenir compte des majuscules.');
  }
  const invalid = selectedGroups.find((group) => !group.canImport);
  if (invalid) {
    throw new Error(`Import refusé pour "${invalid.username}" : ${invalid.errors.join(' ') || 'aucun nouveau compte à importer.'}`);
  }

  const imported = db.transaction(() => {
    let importedResellers = 0;
    let importedClients = 0;
    for (const group of selectedGroups) {
      let reseller = db.prepare('SELECT * FROM resellers WHERE username = ?').get(group.targetUsername);
      if (!reseller) {
        const resellerQuota = group.clients.reduce((sum, client) => {
          const bytes = Number(client.totalGB) || 0;
          return sum + (bytes > 0 ? bytes / (1024 ** 3) : 0);
        }, 0);
        const randomPassword = crypto.randomBytes(32).toString('hex');
        const result = db.prepare(`
          INSERT INTO resellers (
            username, password_hash, data_quota_gb, max_users, protocols,
            allowed_inbound_ids_json, xui_panel_id, mobile_profiles_json, password_setup_required,
            status, notes
          ) VALUES (?, ?, ?, ?, '["xui"]', ?, ?, '["xray","v2ray"]', 1, 'active', ?)
        `).run(
          group.targetUsername,
          bcrypt.hashSync(randomPassword, 10),
          resellerQuota,
          Math.max(1, group.clients.length),
          JSON.stringify(group.inboundIds),
          panelId,
          'Importé depuis 3x-ui (commentaire exact). Quota total initial = somme des quotas clients finis; à ajuster par l’administrateur. Définir un mot de passe avant la première connexion.'
        );
        reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(result.lastInsertRowid);
        importedResellers += 1;
      } else {
        const protocols = [...new Set([...JSON.parse(reseller.protocols || '[]'), 'xui'])];
        const allowedInbounds = [...new Set([...getAllowedInboundIds(reseller), ...group.inboundIds])];
        const mobileProfiles = [...new Set([...getAllowedMobileProfiles(reseller), 'xray', 'v2ray'])];
        db.prepare(`
          UPDATE resellers
          SET protocols = ?, allowed_inbound_ids_json = ?, mobile_profiles_json = ?
          WHERE id = ?
        `).run(JSON.stringify(protocols), JSON.stringify(allowedInbounds), JSON.stringify(mobileProfiles), reseller.id);
      }

      const existingEmails = new Set(
        db.prepare('SELECT email FROM xui_clients WHERE reseller_id = ? AND panel_id = ? AND deleted = 0')
          .all(reseller.id, panelId).map((account) => account.email.toLowerCase())
      );
      const insertClient = db.prepare(`
        INSERT INTO xui_clients (
          reseller_id, panel_id, email, inbound_ids_json, quota_gb, expiry_date, usage_gb,
          last_up_bytes, last_down_bytes, mobile_engine, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'xray', ?)
      `);
      for (const client of group.clients) {
        if (existingEmails.has(client.email.toLowerCase())) continue;
        const totalBytes = Number(client.totalGB) || 0;
        const quotaGb = totalBytes > 0 ? totalBytes / (1024 ** 3) : null;
        const up = Number(client.traffic && client.traffic.up) || 0;
        const down = Number(client.traffic && client.traffic.down) || 0;
        const usageGb = (up + down) / (1024 ** 3);
        const expiryDate = expiryDateFromXui(client.expiryTime);
        const expired = (expiryDate && expiryDate < new Date().toISOString().slice(0, 10))
          || (quotaGb != null && usageGb >= quotaGb);
        const status = expired ? 'locked_expired' : client.enable === false ? 'locked_manual' : 'active';
        insertClient.run(
          reseller.id,
          panelId,
          client.email,
          JSON.stringify([Number(client.inboundId)]),
          quotaGb,
          expiryDate,
          usageGb,
          up,
          down,
          status
        );
        importedClients += 1;
      }
      audit.log(actor.type, actor.name, 'xui_reseller_import',
        `Import de ${group.clients.length} client(s) 3x-ui sous "${group.targetUsername}"`, reseller.id);
    }
    return { importedResellers, importedClients };
  })();
  return imported;
}

async function validateEnabledVlessInboundIds(input, { required = true, panelId = 'default' } = {}) {
  const values = [].concat(input || []).filter((value) => String(value).trim() !== '');
  const ids = [...new Set(values.map(Number))];
  if ((required && !ids.length) || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('Sélectionne au moins un inbound VLESS valide.');
  }
  const availableIds = new Set((await listEnabledVlessInbounds(panelId)).map((inbound) => Number(inbound.id)));
  if (ids.some((id) => !availableIds.has(id))) {
    throw new Error('Un inbound sélectionné est introuvable, désactivé ou n’utilise pas VLESS.');
  }
  return ids;
}

async function refreshPanelUsage(panelId, force) {
  assertConfigured(panelId);
  const now = Date.now();
  if (!force && now - (lastUsageRefreshByPanel.get(panelId) || 0) < 30000) {
    return { syncedQuotaCount: 0, syncedUsageCount: 0 };
  }
  const pending = usageRefreshPromisesByPanel.get(panelId);
  if (pending) return pending;

  const panelApi = panels.getApi(panelId);
  const refresh = (async () => {
    const remoteClients = await panelApi.listClients();
    if (!Array.isArray(remoteClients)) {
      throw new Error('Réponse 3x-ui invalide : liste des clients attendue.');
    }

    const remoteByEmail = new Map(
      remoteClients
        .filter((client) => typeof client.email === 'string')
        .map((client) => [client.email.toLowerCase(), client])
    );
    const tracked = db.prepare('SELECT * FROM xui_clients WHERE panel_id = ? AND deleted = 0').all(panelId);
    const syncedStatuses = new Map();
    let syncedQuotaCount = 0;
    let syncedUsageCount = 0;
    const today = new Date().toISOString().slice(0, 10);
    for (const account of tracked) {
      const remote = remoteByEmail.get(account.email.toLowerCase());
      if (!remote) continue;

      const legacyQuotaRepair = needsQuotaUnitRepair(remote.totalGB, account.quota_gb);
      const remoteQuotaGb = legacyQuotaRepair
        ? account.quota_gb
        : quotaBytesToGb(remote.totalGB);
      const currentQuotaGb = account.quota_gb == null ? null : Number(account.quota_gb);
      const quotaChanged = currentQuotaGb !== remoteQuotaGb;
      const trafficSample = applyTrafficSample(account, remote.traffic);
      const currentUsageGb = trafficSample
        ? trafficSample.usageGb
        : (Number(account.usage_gb) || 0);
      let status = account.status;
      const expiredByDate = account.expiry_date && account.expiry_date < today;
      const exhausted = remoteQuotaGb != null && currentUsageGb >= remoteQuotaGb;
      if (status === 'locked_expired') {
        const reseller = db.prepare('SELECT status FROM resellers WHERE id = ?').get(account.reseller_id);
        if (reseller && reseller.status === 'active' && !expiredByDate && !exhausted) status = 'active';
      } else if (status === 'active' && (expiredByDate || exhausted)) {
        status = 'locked_expired';
      }

      const patch = {};
      if (legacyQuotaRepair) patch.totalGB = quotaGbToBytes(account.quota_gb);
      if (status !== account.status) patch.enable = status === 'active';
      if (Object.keys(patch).length) {
        await panelApi.updateClient(account.email, JSON.parse(account.inbound_ids_json), patch);
      }
      if (legacyQuotaRepair) remote.totalGB = patch.totalGB;
      if (quotaChanged || status !== account.status) {
        db.prepare('UPDATE xui_clients SET quota_gb = ?, status = ? WHERE id = ?')
          .run(remoteQuotaGb, status, account.id);
      }
      if (quotaChanged || legacyQuotaRepair) {
        syncedQuotaCount += 1;
        audit.log(
          'system',
          'système (XUI)',
          legacyQuotaRepair ? 'xui_quota_unit_repair' : 'xui_quota_sync',
          legacyQuotaRepair
            ? `Quota 3x-ui corrigé en octets pour "${account.email}"`
            : `Quota TFLOW synchronisé depuis 3x-ui pour "${account.email}" : ${remoteQuotaGb == null ? 'illimité' : `${remoteQuotaGb} Go`}`,
          account.reseller_id
        );
      }
      if (status !== account.status) {
        syncedStatuses.set(account.id, status);
      }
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

        const status = syncedStatuses.get(account.id) || (account.status === 'missing_remote'
          ? (remote.enable === false ? 'locked_manual' : 'active')
          : account.status);
        const traffic = remote.traffic;
        if (!traffic || !Number.isFinite(Number(traffic.up)) || !Number.isFinite(Number(traffic.down))) {
          if (status !== account.status) updateStatus.run(status, account.id);
          continue;
        }

        const sample = applyTrafficSample(account, traffic);
        if (!sample) continue;
        if (Math.abs((Number(account.usage_gb) || 0) - sample.usageGb) > 1e-6) {
          syncedUsageCount += 1;
        }
        updateUsage.run(sample.usageGb, sample.lastUpBytes, sample.lastDownBytes, status, account.id);
      }
    });
    updateMany(tracked);
    lastUsageRefreshByPanel.set(panelId, Date.now());
    return { syncedQuotaCount, syncedUsageCount };
  })();

  try {
    usageRefreshPromisesByPanel.set(panelId, refresh);
    return await refresh;
  } finally {
    usageRefreshPromisesByPanel.delete(panelId);
  }
}

async function refreshUsage({ force = false, panelId } = {}) {
  const panelIds = panelId == null
    ? db.prepare('SELECT DISTINCT panel_id FROM xui_clients WHERE deleted = 0').all().map((row) => row.panel_id)
    : [String(panelId)];
  const result = { syncedQuotaCount: 0, syncedUsageCount: 0 };
  for (const id of panelIds) {
    const panelResult = await refreshPanelUsage(id, force);
    result.syncedQuotaCount += panelResult.syncedQuotaCount;
    result.syncedUsageCount += panelResult.syncedUsageCount;
  }
  return result;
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

function validateImportedClientId(value) {
  if (typeof value !== 'string' || !value.trim()
    || Array.from(value).length > 255 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Identifiant client 3x-ui invalide (1 à 255 caractères imprimables requis).');
  }
  return value;
}

function validateClientName(value) {
  const name = String(value || '').trim();
  if (!name || Array.from(name).length > 128 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Le nom du client doit contenir de 1 à 128 caractères imprimables.');
  }
  return name;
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
  const reseller = getReseller(resellerId);
  assertResellerCanUseXui(reseller);
  const panelId = getPanelId(reseller);
  assertConfigured(panelId);
  const panelApi = panels.getApi(panelId);
  const email = validateClientName(input.name === undefined ? input.email : input.name);
  const quotaGb = parseQuotaGb(input.quotaGb);
  const expiry = parseExpiryDate(input.expiryDate);
  const inboundIds = parseInboundIds(input.inboundIds);
  const panelProfileSlots = getPanelMobileProfileSlots(panelId);
  const allowedMobileProfiles = getAllowedMobileProfiles(reseller)
    .filter((profile) => profile === 'xray' || profile === 'v2ray');
  const mobileEngine = String(input.mobileEngine || allowedMobileProfiles[0] || 'xray').toLowerCase();
  if (!panelProfileSlots.some((slot) => slot.startsWith(mobileEngine))) {
    throw new Error('Le moteur mobile choisi ne correspond pas à ce panel XUI.');
  }
  const installationId = mobileIdentity.normalizeInstallationId(input.appInstallationId);
  const mobileIdHash = installationId ? mobileIdentity.hashInstallationId(installationId) : null;
  if ((mobileIdHash || input.mobileEngine) && !allowedMobileProfiles.includes(mobileEngine)) {
    throw new Error('Le moteur mobile choisi n’est pas autorisé pour ce revendeur.');
  }
  assertMobileInstallationAvailable(mobileIdHash);
  if (db.prepare('SELECT id FROM xui_clients WHERE panel_id = ? AND email = ? COLLATE NOCASE AND deleted = 0')
    .get(panelId, email)) {
    throw new Error('Cet identifiant XUI est déjà géré dans TFLOW.');
  }

  const inbounds = await listEnabledInbounds(panelId);
  const enabledIds = new Set(inbounds.map((inbound) => Number(inbound.id)));
  if (inboundIds.some((id) => !enabledIds.has(id))) {
    throw new Error('Un inbound sélectionné est introuvable ou désactivé dans 3x-ui.');
  }
  const inbound = inbounds.find((item) => Number(item.id) === inboundIds[0]);
  const protocol = String(inbound.protocol || '').toLowerCase();
  if (protocol !== 'vless') {
    throw new Error('Choisis un inbound VLESS actif pour créer ce compte.');
  }
  if (!getAllowedInboundIds(reseller).includes(inboundIds[0])) {
    throw new Error('Cet inbound VLESS n’est pas autorisé pour ton compte revendeur.');
  }
  await refreshUsage({ panelId });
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

  const usageToken = usageShare.createTokenPair();
  await panelApi.createClient({ client, inboundIds });

  try {
    const result = db.prepare(`
      INSERT INTO xui_clients (
        reseller_id, panel_id, email, inbound_ids_json, quota_gb, expiry_date,
        mobile_id_hash, mobile_engine, usage_share_token_hash, usage_share_token_encrypted, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
    `).run(
      reseller.id, panelId, email, JSON.stringify(inboundIds), quotaGb, expiry.date,
      mobileIdHash, mobileEngine, usageToken.tokenHash, usageToken.encryptedToken
    );
    audit.log(actor.type, actor.name, 'xui_client_create',
      `Création du compte XUI "${email}"`, reseller.id);
    return {
      ...db.prepare('SELECT * FROM xui_clients WHERE id = ?').get(result.lastInsertRowid),
      usageShareToken: usageToken.token
    };
  } catch (error) {
    try {
      await panelApi.deleteClient(email, inboundIds);
    } catch (cleanupError) {
      throw new Error(`Le compte a été créé dans 3x-ui mais son enregistrement TFLOW a échoué; suppression distante impossible : ${cleanupError.message}`);
    }
    throw new Error(`Impossible d’enregistrer le compte XUI dans TFLOW : ${error.message}`);
  }
}

async function editClient(accountId, resellerId, input, actor) {
  const reseller = getReseller(resellerId);
  assertResellerCanUseXui(reseller);
  const previousAccount = getAccount(accountId, resellerId);
  assertConfigured(previousAccount.panel_id);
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
  const allowedMobileProfiles = getAllowedMobileProfiles(reseller)
    .filter((profile) => profile === 'xray' || profile === 'v2ray');
  const mobileEngine = String(input.mobileEngine || previousAccount.mobile_engine || 'xray').toLowerCase();
  if (!getPanelMobileProfileSlots(previousAccount.panel_id || getPanelId(reseller))
    .some((slot) => slot.startsWith(mobileEngine))) {
    throw new Error('Le moteur mobile choisi ne correspond pas à ce panel XUI.');
  }
  if ((mobileIdHash || input.mobileEngine) && !allowedMobileProfiles.includes(mobileEngine)) {
    throw new Error('Le moteur mobile choisi n’est pas autorisé pour ce revendeur.');
  }
  await refreshUsage({ panelId: previousAccount.panel_id });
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

  await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), {
    totalGB: quotaGbToBytes(quotaGb),
    expiryTime: expiry.timestamp,
    enable
  });
  db.prepare('UPDATE xui_clients SET quota_gb = ?, expiry_date = ?, status = ?, mobile_id_hash = ?, mobile_public_key = ?, mobile_engine = ? WHERE id = ?')
    .run(quotaGb, expiry.date, status, mobileIdHash, mobilePublicKey, mobileEngine, account.id);
  audit.log(actor.type, actor.name, 'xui_client_edit', `Modification du compte XUI "${account.email}"`, reseller.id);
  return { ...account, quota_gb: quotaGb, expiry_date: expiry.date, status };
}

async function setClientEnabled(accountId, resellerId, enabled, actor) {
  const reseller = getReseller(resellerId);
  const account = getAccount(accountId, resellerId);
  assertConfigured(account.panel_id);
  await refreshUsage({ panelId: account.panel_id });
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

  await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: Boolean(enabled) });
  db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
  audit.log(actor.type, actor.name, enabled ? 'xui_client_unlock' : 'xui_client_lock',
    `${enabled ? 'Réactivation' : 'Verrouillage'} du compte XUI "${account.email}"`, reseller.id);
}

async function deleteClient(accountId, resellerId, actor) {
  let account = getAccount(accountId, resellerId);
  if (account.status !== 'missing_remote') {
    assertConfigured(account.panel_id);
    await refreshUsage({ panelId: account.panel_id });
    account = getAccount(accountId, resellerId);
    if (account.status !== 'missing_remote') {
      await apiForAccount(account).deleteClient(account.email, JSON.parse(account.inbound_ids_json));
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
  const account = getAccount(accountId, resellerId);
  assertConfigured(account.panel_id);
  const links = await apiForAccount(account).getClientLinks(account.email);
  if (!Array.isArray(links) || links.some((link) => typeof link !== 'string')) {
    throw new Error('Réponse 3x-ui invalide : liens de connexion attendus.');
  }
  return { email: account.email, links };
}

async function getClientMobileProfile(accountId, resellerId) {
  const account = getAccount(accountId, resellerId);
  const engine = String(account.mobile_engine || '').toLowerCase();
  if (!['xray', 'v2ray'].includes(engine)) {
    throw new Error('Aucun moteur Xray ou V2Ray n’est associé à ce compte.');
  }
  const panelId = account.panel_id || 'default';
  const profileSlot = getPanelMobileProfileSlots(panelId)
    .find((slot) => slot.startsWith(engine));
  if (!profileSlot) {
    throw new Error(`Aucun profil ${engine.toUpperCase()} associé au panel de ce compte.`);
  }
  const clientUuid = await getClientUuid(account.email, panelId);
  return {
    profileSlot,
    engine,
    coreConfig: mobileProfileStore.getBoundXuiProfileConfig(profileSlot, clientUuid)
  };
}

async function getClientUuid(email, panelId = 'default') {
  assertConfigured(panelId);
  const panelApi = panels.getApi(panelId);
  const remoteClients = await panelApi.listClients();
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
    const links = await panelApi.getClientLinks(email);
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
  for (const account of accounts) {
    if (account.status !== 'missing_remote') assertConfigured(account.panel_id);
    if (newStatus !== 'active') {
      if (account.status === 'missing_remote') continue;
      await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: false });
      db.prepare("UPDATE xui_clients SET status = 'locked_reseller' WHERE id = ?").run(account.id);
    } else {
      const expiredByDate = account.expiry_date && account.expiry_date < new Date().toISOString().slice(0, 10);
      const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
      const status = expiredByDate || expiredByQuota ? 'locked_expired' : 'active';
      if (account.status === 'missing_remote') continue;
      await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: status === 'active' });
      db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
    }
  }
  audit.log(actor.type, actor.name, 'xui_reseller_sync',
    `Comptes XUI synchronisés après changement de statut du revendeur #${resellerId}`, resellerId);
}

async function runEnforcement() {
  const accounts = db.prepare('SELECT * FROM xui_clients WHERE deleted = 0').all();
  if (!accounts.length) return;
  await refreshUsage({ force: true });
  const today = new Date().toISOString().slice(0, 10);
  for (const account of accounts) {
    if (account.status === 'missing_remote' || account.status === 'locked_manual') continue;
    const reseller = db.prepare('SELECT status FROM resellers WHERE id = ?').get(account.reseller_id);
    if (!reseller) continue;

    if (reseller.status !== 'active') {
      if (account.status !== 'locked_reseller') {
        await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: false });
        db.prepare("UPDATE xui_clients SET status = 'locked_reseller' WHERE id = ?").run(account.id);
      }
      continue;
    }

    if (account.status === 'locked_reseller') {
      const expiredByDate = account.expiry_date && account.expiry_date < today;
      const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
      const status = expiredByDate || expiredByQuota ? 'locked_expired' : 'active';
      await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: status === 'active' });
      db.prepare('UPDATE xui_clients SET status = ? WHERE id = ?').run(status, account.id);
      continue;
    }

    const expiredByDate = account.expiry_date && account.expiry_date < today;
    const expiredByQuota = account.quota_gb != null && Number(account.usage_gb) >= account.quota_gb;
    if (account.status === 'active' && (expiredByDate || expiredByQuota)) {
      await apiForAccount(account).updateClient(account.email, JSON.parse(account.inbound_ids_json), { enable: false });
      db.prepare("UPDATE xui_clients SET status = 'locked_expired' WHERE id = ?").run(account.id);
      audit.log('system', 'système (XUI)', 'xui_client_expire',
        `Compte XUI "${account.email}" suspendu (${expiredByDate ? 'expiration' : 'quota atteint'})`, account.reseller_id);
    }
  }
}

async function deleteAllForReseller(resellerId) {
  const accounts = db.prepare('SELECT * FROM xui_clients WHERE reseller_id = ? AND deleted = 0').all(resellerId);
  for (const account of accounts) {
    if (account.status !== 'missing_remote') {
      assertConfigured(account.panel_id);
      await apiForAccount(account).deleteClient(account.email, JSON.parse(account.inbound_ids_json));
    }
  }
  db.prepare('DELETE FROM xui_clients WHERE reseller_id = ?').run(resellerId);
}

function countManagedClientsForInbound(inboundId, panelId = 'default') {
  const rows = db.prepare('SELECT inbound_ids_json FROM xui_clients WHERE panel_id = ? AND deleted = 0').all(panelId);
  return rows.filter((row) => JSON.parse(row.inbound_ids_json).includes(Number(inboundId))).length;
}

function countManagedClients() {
  return db.prepare('SELECT COUNT(*) AS count FROM xui_clients WHERE deleted = 0').get().count;
}

module.exports = {
  api,
  getApi,
  listPanels,
  isAnyConfigured,
  isConfigured,
  getConfigurationError,
  getPanelId,
  getPanelSettings,
  getDefaultPanelSettings,
  savePanelSettings,
  saveDefaultPanelSettings,
  listInbounds,
  listEnabledInbounds,
  listEnabledVlessInbounds,
  getInboundMobileProfileSlots,
  getPanelMobileProfileSlots,
  getMobileProfileSlotsForAccount,
  getMobileProfileSlotForAccount,
  setInboundMobileProfileSlots,
  getOnlineEmails,
  getOnlineEmailsByPanel,
  getAllowedInboundIds,
  getAllowedMobileProfiles,
  getResellerImportPreview,
  getPanelSyncPreview,
  importResellersByComment,
  validateEnabledVlessInboundIds,
  listAccounts,
  refreshUsage,
  createClient,
  editClient,
  setClientEnabled,
  deleteClient,
  getClientLinks,
  getClientUuid,
  getClientMobileProfile,
  syncResellerStatus,
  runEnforcement,
  deleteAllForReseller,
  countManagedClientsForInbound,
  countManagedClients,
  getManagedClientCount: countManagedClients,
  getClientUuid
};
