const { randomUUID } = require('node:crypto');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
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
  allowedHosts: config.XUI_API_ALLOWED_HOSTS,
  tlsServerName: config.XUI_API_TLS_SERVER_NAME
});

let lastUsageRefresh = 0;
let usageRefreshPromise = null;
let lastOnlineClientRefresh = 0;
let onlineClientRefreshPromise = null;
let cachedOnlineEmails = new Set();
const ONLINE_CLIENT_CACHE_MS = 5000;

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

async function getOnlineEmails() {
  assertConfigured();
  if (Date.now() - lastOnlineClientRefresh < ONLINE_CLIENT_CACHE_MS) {
    return new Set(cachedOnlineEmails);
  }
  if (onlineClientRefreshPromise) {
    const emails = await onlineClientRefreshPromise;
    return new Set(emails);
  }

  onlineClientRefreshPromise = api.listOnlineClients()
    .then((emails) => {
      cachedOnlineEmails = new Set(emails);
      lastOnlineClientRefresh = Date.now();
      return [...cachedOnlineEmails];
    })
    .finally(() => {
      onlineClientRefreshPromise = null;
    });
  return new Set(await onlineClientRefreshPromise);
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

async function listEnabledVlessInbounds() {
  return (await listEnabledInbounds()).filter((inbound) =>
    String(inbound.protocol || '').toLowerCase() === 'vless'
  );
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

function getResellerImportPreview() {
  assertConfigured();
  return api.listClients().then((remoteClients) => {
    if (!Array.isArray(remoteClients)) throw new Error('Réponse 3x-ui invalide : liste des clients attendue.');
    const groups = new Map();
    const inboundById = new Map();
    const enabledVlessInbounds = new Set();
    return api.listInbounds().then((inbounds) => {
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
        db.prepare('SELECT email, reseller_id FROM xui_clients WHERE deleted = 0')
          .all().map((account) => [account.email.toLowerCase(), account])
      );
      const resellers = db.prepare('SELECT id, username, protocols, mobile_profiles_json, data_quota_gb, max_users FROM resellers').all();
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

        const exactReseller = exactResellerByUsername.get(group.username) || null;
        const foldedReseller = foldedResellerNames.get(group.username.toLowerCase()) || null;
        if (!/^[\p{L}\p{N}_. -]{1,64}$/u.test(group.username)) {
          group.errors.push('Le commentaire doit contenir 1 à 64 lettres, chiffres, espaces, points, tirets ou tirets bas pour être un nom de revendeur.');
        }
        if (group.username !== group.username.trim()) {
          group.errors.push('Le commentaire ne peut pas commencer ou finir par un espace.');
        }
        if (!exactReseller && foldedReseller) {
          group.errors.push(`Collision de nom avec le revendeur existant "${foldedReseller.username}".`);
        }

        const existingIds = new Set(group.inboundIds);
        const newClients = [];
        const clientSummaries = [];
        for (const client of group.clients) {
          const tracked = typeof client.email === 'string' && trackedByEmail.get(client.email.toLowerCase());
          const bytes = Number(client.totalGB) || 0;
          clientSummaries.push({
            email: client.email,
            quotaGb: bytes > 0 ? bytes / (1024 ** 3) : null,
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
          const protocols = JSON.parse(exactReseller.protocols || '[]');
          if (!protocols.includes('xui')) {
            group.errors.push(`Le revendeur "${exactReseller.username}" n’a pas accès au protocole XUI.`);
          }
          const stats = quota.getResellerStats(exactReseller);
          const activeCount = stats.activeClientCount || 0;
          if (activeCount + newClients.length > exactReseller.max_users) {
            group.errors.push(`La limite utilisateurs de "${exactReseller.username}" est insuffisante pour importer les comptes.`);
          }
          const importedQuota = newClients.reduce((sum, client) => {
            const bytes = Number(client.totalGB) || 0;
            return sum + (bytes > 0 ? bytes / (1024 ** 3) : 0);
          }, 0);
          const hasUnlimitedAccount = newClients.some((client) => !(Number(client.totalGB) > 0));
          if (exactReseller.data_quota_gb != null
            && (hasUnlimitedAccount || stats.totalCommittedGb + importedQuota > exactReseller.data_quota_gb)) {
            group.errors.push(`Le quota total de "${exactReseller.username}" est insuffisant pour importer les comptes.`);
          }
        }

        group.errors = [...new Set(group.errors)];
        return {
          ...group,
          clientSummaries,
          inboundLabels: [...existingIds].map((id) => {
            const inbound = inboundById.get(id);
            return `${inbound ? (inbound.remark || inbound.tag || 'VLESS') : 'VLESS'} :${inbound ? inbound.port : id}`;
          }),
          existingReseller: exactReseller ? exactReseller.username : null,
          newClientCount: newClients.length,
          canImport: group.errors.length === 0 && (exactReseller ? true : newClients.length > 0)
        };
      });
    });
  });
}

async function importResellersByComment(comments, actor) {
  const selected = [...new Set([].concat(comments || []).filter((value) => typeof value === 'string'))];
  if (!selected.length) throw new Error('Sélectionne au moins un commentaire à importer.');
  const preview = await getResellerImportPreview();
  const byUsername = new Map(preview.map((group) => [group.username, group]));
  const selectedGroups = selected.map((username) => byUsername.get(username));
  if (selectedGroups.some((group) => !group)) {
    throw new Error('La liste des commentaires a changé depuis l’aperçu. Recharge la prévisualisation.');
  }
  if (new Set(selected.map((username) => username.toLowerCase())).size !== selected.length) {
    throw new Error('Les commentaires sélectionnés ne diffèrent que par la casse. Importe-les séparément pour éviter deux noms de revendeur ambigus.');
  }
  const invalid = selectedGroups.find((group) => !group.canImport);
  if (invalid) {
    throw new Error(`Import refusé pour "${invalid.username}" : ${invalid.errors.join(' ') || 'aucun nouveau compte à importer.'}`);
  }

  const imported = db.transaction(() => {
    let importedResellers = 0;
    let importedClients = 0;
    for (const group of selectedGroups) {
      let reseller = db.prepare('SELECT * FROM resellers WHERE username = ?').get(group.username);
      if (!reseller) {
        const resellerQuota = group.clients.reduce((sum, client) => {
          const bytes = Number(client.totalGB) || 0;
          return sum + (bytes > 0 ? bytes / (1024 ** 3) : 0);
        }, 0);
        const randomPassword = crypto.randomBytes(32).toString('hex');
        const result = db.prepare(`
          INSERT INTO resellers (
            username, password_hash, data_quota_gb, max_users, protocols,
            allowed_inbound_ids_json, mobile_profiles_json, password_setup_required,
            status, notes
          ) VALUES (?, ?, ?, ?, '["xui"]', ?, '["xray"]', 1, 'active', ?)
        `).run(
          group.username,
          bcrypt.hashSync(randomPassword, 10),
          resellerQuota,
          Math.max(1, group.clients.length),
          JSON.stringify(group.inboundIds),
          'Importé depuis 3x-ui (commentaire exact). Quota total initial = somme des quotas clients finis; à ajuster par l’administrateur. Définir un mot de passe avant la première connexion.'
        );
        reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(result.lastInsertRowid);
        importedResellers += 1;
      } else {
        const protocols = [...new Set([...JSON.parse(reseller.protocols || '[]'), 'xui'])];
        const allowedInbounds = [...new Set([...getAllowedInboundIds(reseller), ...group.inboundIds])];
        const mobileProfiles = [...new Set([...getAllowedMobileProfiles(reseller), 'xray'])];
        db.prepare(`
          UPDATE resellers
          SET protocols = ?, allowed_inbound_ids_json = ?, mobile_profiles_json = ?
          WHERE id = ?
        `).run(JSON.stringify(protocols), JSON.stringify(allowedInbounds), JSON.stringify(mobileProfiles), reseller.id);
      }

      const existingEmails = new Set(
        db.prepare('SELECT email FROM xui_clients WHERE reseller_id = ? AND deleted = 0')
          .all(reseller.id).map((account) => account.email.toLowerCase())
      );
      const insertClient = db.prepare(`
        INSERT INTO xui_clients (
          reseller_id, email, inbound_ids_json, quota_gb, expiry_date, usage_gb,
          last_up_bytes, last_down_bytes, mobile_engine, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'xray', ?)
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
        `Import de ${group.clients.length} client(s) 3x-ui sous "${group.username}"`, reseller.id);
    }
    return { importedResellers, importedClients };
  })();
  return imported;
}

async function validateEnabledVlessInboundIds(input, { required = true } = {}) {
  const values = [].concat(input || []).filter((value) => String(value).trim() !== '');
  const ids = [...new Set(values.map(Number))];
  if ((required && !ids.length) || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('Sélectionne au moins un inbound VLESS valide.');
  }
  const availableIds = new Set((await listEnabledVlessInbounds()).map((inbound) => Number(inbound.id)));
  if (ids.some((id) => !availableIds.has(id))) {
    throw new Error('Un inbound sélectionné est introuvable, désactivé ou n’utilise pas VLESS.');
  }
  return ids;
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
  assertConfigured();
  const reseller = getReseller(resellerId);
  assertResellerCanUseXui(reseller);
  const email = validateClientName(input.name === undefined ? input.email : input.name);
  const quotaGb = parseQuotaGb(input.quotaGb);
  const expiry = parseExpiryDate(input.expiryDate);
  const inboundIds = parseInboundIds(input.inboundIds);
  const allowedMobileProfiles = getAllowedMobileProfiles(reseller).filter((profile) => profile === 'xray' || profile === 'v2ray');
  const mobileEngine = String(input.mobileEngine || allowedMobileProfiles[0] || 'xray').toLowerCase();
  const installationId = mobileIdentity.normalizeInstallationId(input.appInstallationId);
  const mobileIdHash = installationId ? mobileIdentity.hashInstallationId(installationId) : null;
  if ((mobileIdHash || input.mobileEngine) && !allowedMobileProfiles.includes(mobileEngine)) {
    throw new Error('Le moteur mobile choisi n’est pas autorisé pour ce revendeur.');
  }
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
  if (protocol !== 'vless') {
    throw new Error('Choisis un inbound VLESS actif pour créer ce compte.');
  }
  if (!getAllowedInboundIds(reseller).includes(inboundIds[0])) {
    throw new Error('Cet inbound VLESS n’est pas autorisé pour ton compte revendeur.');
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
      INSERT INTO xui_clients (
        reseller_id, email, inbound_ids_json, quota_gb, expiry_date, mobile_id_hash, mobile_engine, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')
    `).run(reseller.id, email, JSON.stringify(inboundIds), quotaGb, expiry.date, mobileIdHash, mobileEngine);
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
  const allowedMobileProfiles = getAllowedMobileProfiles(reseller)
    .filter((profile) => profile === 'xray' || profile === 'v2ray');
  const mobileEngine = String(input.mobileEngine || previousAccount.mobile_engine || 'xray').toLowerCase();
  if ((mobileIdHash || input.mobileEngine) && !allowedMobileProfiles.includes(mobileEngine)) {
    throw new Error('Le moteur mobile choisi n’est pas autorisé pour ce revendeur.');
  }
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
  db.prepare('UPDATE xui_clients SET quota_gb = ?, expiry_date = ?, status = ?, mobile_id_hash = ?, mobile_public_key = ?, mobile_engine = ? WHERE id = ?')
    .run(quotaGb, expiry.date, status, mobileIdHash, mobilePublicKey, mobileEngine, account.id);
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
  listEnabledVlessInbounds,
  getOnlineEmails,
  getAllowedInboundIds,
  getAllowedMobileProfiles,
  getResellerImportPreview,
  importResellersByComment,
  validateEnabledVlessInboundIds,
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
