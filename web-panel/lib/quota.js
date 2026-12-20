const db = require('../db/database');
const format = require('./format');

function getActiveClients(resellerId) {
  return db.prepare('SELECT * FROM clients WHERE reseller_id = ? AND deleted = 0').all(resellerId);
}

function getAllocatedQuotaSum(resellerId) {
  // Sum of quota_gb for active clients that have a finite quota (NULL/unlimited clients don't add a number here,
  // they are blocked separately - a reseller with a finite total quota cannot hand out an "unlimited" client).
  const row = db.prepare(
    `SELECT COALESCE(SUM(quota_gb), 0) AS total FROM clients WHERE reseller_id = ? AND deleted = 0 AND quota_gb IS NOT NULL`
  ).get(resellerId);
  const xuiRow = db.prepare(
    `SELECT COALESCE(SUM(quota_gb), 0) AS total FROM xui_clients
     WHERE reseller_id = ? AND deleted = 0 AND quota_gb IS NOT NULL`
  ).get(resellerId);
  return row.total + xuiRow.total;
}

function getRemainingSellableQuotaGb(dataQuotaGb, totalCommittedGb) {
  if (dataQuotaGb == null) return null;
  return Math.max(0, dataQuotaGb - totalCommittedGb);
}

// Sum of max_connections across all non-deleted SSH clients - i.e. the total simultaneous
// connection capacity the reseller has already handed out. Locked/expired clients still
// count (same convention as getAllocatedQuotaSum): they could be unlocked at any time and
// their reserved slots must not be silently double-booked to another client in the meantime.
function getAllocatedConnectionsSum(resellerId, excludeClientId) {
  const row = db.prepare(
    `SELECT COALESCE(SUM(max_connections), 0) AS total FROM clients
     WHERE reseller_id = ? AND deleted = 0 AND type = 'ssh' AND id != ?`
  ).get(resellerId, excludeClientId || -1);
  return row.total;
}

function buildLiveUsageSnapshot(
  reseller,
  activeClients,
  onlineXuiEmails = new Set(),
  onlineSshCounts
) {
  const clientsLib = require('./clients');
  const system = require('./system');
  const onlineCounts = onlineSshCounts || system.getOnlineSshCounts();
  const xuiClients = db.prepare(
    'SELECT id, panel_id, email, quota_gb, usage_gb, status FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
  ).all(reseller.id);
  let consumedActiveGb = 0;
  let onlineClientCount = 0;
  const allocatedQuotaGb = activeClients.reduce(
    (total, client) => total + (client.quota_gb == null ? 0 : client.quota_gb),
    0
  ) + xuiClients.reduce((total, client) => total + (client.quota_gb == null ? 0 : client.quota_gb), 0);
  const totalCommittedGb = allocatedQuotaGb + (reseller.consumed_quota_gb || 0);
  const clients = activeClients.map((client) => {
    const usageGb = clientsLib.clientUsageGb(client);
    const onlineCount = client.type === 'ssh' ? (onlineCounts.get(client.identifier) || 0) : null;
    if (onlineCount) onlineClientCount += Math.min(onlineCount, client.max_connections || onlineCount);
    if (usageGb != null) consumedActiveGb += usageGb;
    return {
      id: client.id,
      type: client.type,
      usageGb,
      quotaGb: client.quota_gb,
      onlineCount,
      maxConnections: client.max_connections
    };
  });
  const xuiClientSnapshots = xuiClients.map((client) => {
    const usageGb = Number(client.usage_gb) || 0;
    const panelEmails = onlineXuiEmails instanceof Map
      ? onlineXuiEmails.get(client.panel_id || 'default')
      : onlineXuiEmails;
    const onlineCount = panelEmails && panelEmails.has(String(client.email).toLowerCase()) ? 1 : 0;
    consumedActiveGb += usageGb;
    onlineClientCount += onlineCount;
    return {
      id: client.id,
      type: 'xui',
      email: client.email,
      usageGb,
      quotaGb: client.quota_gb,
      status: client.status,
      onlineCount
    };
  });
  const onlineXuiClientCount = xuiClientSnapshots.reduce((total, client) => total + client.onlineCount, 0);

  return {
    onlineClientCount,
    onlineXuiClientCount,
    consumedTotalGb: Math.max(
      0,
      consumedActiveGb +
        (reseller.consumed_quota_gb || 0) -
        (reseller.quota_reset_offset_gb || 0)
    ),
    consumedByDeletedGb: reseller.consumed_quota_gb || 0,
    dataQuotaGb: reseller.data_quota_gb,
    allocatedQuotaGb,
    totalCommittedGb,
    remainingQuotaGb: getRemainingSellableQuotaGb(reseller.data_quota_gb, totalCommittedGb),
    clients,
    xuiClients: xuiClientSnapshots
  };
}

function getResellerLiveUsage(reseller, onlineXuiEmails = new Set(), onlineSshCounts) {
  return buildLiveUsageSnapshot(
    reseller,
    getActiveClients(reseller.id),
    onlineXuiEmails,
    onlineSshCounts
  );
}

function getResellerStats(reseller, onlineXuiEmails = new Set(), onlineSshCounts) {
  const active = getActiveClients(reseller.id);
  const xuiClients = db.prepare(
    'SELECT id, panel_id, email, quota_gb, usage_gb, expiry_date, status FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
  ).all(reseller.id);
  const allocated = getAllocatedQuotaSum(reseller.id);
  const totalCommitted = allocated + (reseller.consumed_quota_gb || 0);
  const allocatedConnections = getAllocatedConnectionsSum(reseller.id);

  const liveUsage = buildLiveUsageSnapshot(reseller, active, onlineXuiEmails, onlineSshCounts);

  let lockedCount = xuiClients.filter((client) => client.status !== 'active').length;
  let expiredCount = xuiClients.filter((client) => client.status === 'locked_expired').length;
  const clientsWithLive = active.map((c, index) => {
    const usageGb = liveUsage.clients[index].usageGb;
    const online = liveUsage.clients[index].onlineCount;
    if (c.status !== 'active') lockedCount += 1;
    if (c.status === 'locked_expired') expiredCount += 1;
    return { ...c, _online: online, usageGb: usageGb };
  });

  return {
    activeClientCount: active.length + xuiClients.length,
    onlineClientCount: liveUsage.onlineClientCount,
    lockedClientCount: lockedCount,
    expiredClientCount: expiredCount,
    allocatedQuotaGb: allocated,
    remainingQuotaGb: getRemainingSellableQuotaGb(reseller.data_quota_gb, totalCommitted),
    consumedByDeletedGb: reseller.consumed_quota_gb || 0,
    // "Display reset" only ever moves quota_reset_offset_gb - it never touches consumed_quota_gb
    // (the historical banked total from deleted/reset clients) or any client's own live usage.
    // Subtracting it here is what makes an admin reset show 0 immediately while clients keep
    // their own counters untouched, with future consumption growing the total again from 0.
    consumedTotalGb: liveUsage.consumedTotalGb,
    // Deliberately NOT offset-adjusted: this is the admission-control ceiling used to decide
    // whether a reseller can still be handed a new client quota, and must stay tied to real
    // commitments (allocated quotas + banked usage) - a display reset must never free up
    // room to over-allocate beyond the reseller's actual data_quota_gb.
    totalCommittedGb: totalCommitted,
    allocatedConnections: allocatedConnections,
    clients: clientsWithLive,
    xuiClients: liveUsage.xuiClients
  };
}

// Throws with a human-readable French message if the reseller cannot create/grant this
// many SSH connection slots. `max_users` is the reseller's total allowed simultaneous
// online-connections ceiling (the SUM of every SSH client's own "max simultaneous
// connections" must stay within it) - not just a count of client accounts.
// `excludeClientId` lets an edit re-check the sum without counting the client's own
// pre-edit row twice.
function assertConnectionsWithinLimit(reseller, maxConnections, excludeClientId) {
  const already = getAllocatedConnectionsSum(reseller.id, excludeClientId);
  const projected = already + (maxConnections || 0);
  if (projected > reseller.max_users) {
    const remaining = Math.max(0, reseller.max_users - already);
    throw new Error(
      `Limite de connexions simultanées atteinte : la somme des limites de connexion de vos comptes SSH ne peut pas dépasser ${reseller.max_users}. Il vous reste ${remaining} connexion(s) disponible(s) à répartir.`
    );
  }
}

// Throws with a human-readable French message if the reseller cannot create this client.
function assertCanCreateClient(reseller, { quotaGb, protocols, maxConnections, type, excludeXuiAccountId }) {
  if (reseller.status !== 'active') {
    throw new Error('Votre compte reseller est verrouillé, vous ne pouvez pas créer de nouveaux comptes.');
  }

  const stats = getResellerStats(reseller);
  const excludedXuiAccount = excludeXuiAccountId
    ? db.prepare('SELECT id FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0')
      .get(excludeXuiAccountId, reseller.id)
    : null;
  if (stats.activeClientCount - (excludedXuiAccount ? 1 : 0) >= reseller.max_users) {
    throw new Error(`Limite atteinte : votre compte permet au maximum ${reseller.max_users} utilisateur(s) actif(s).`);
  }

  const allowedProtocols = JSON.parse(reseller.protocols || '[]');
  if (type !== 'xui' && (protocols || []).includes('xui')) {
    throw new Error('Le protocole XUI doit être géré depuis la page dédiée aux tunnels 3x-ui.');
  }
  if (type === 'xui' && (protocols || []).some((protocol) => protocol !== 'xui')) {
    throw new Error('Type de protocole invalide pour un compte XUI.');
  }
  for (const p of protocols || []) {
    if (!allowedProtocols.includes(p)) {
      throw new Error(`Protocole non autorisé pour votre compte : ${p}`);
    }
  }

  if (type === 'ssh') {
    assertConnectionsWithinLimit(reseller, maxConnections);
  }

  if (reseller.data_quota_gb == null) {
    return; // reseller has unlimited quota, no further check needed
  }

  if (quotaGb == null) {
    throw new Error('Votre compte a un quota de data limité : vous devez fixer un quota précis pour ce client (pas "illimité").');
  }

  const excludedQuota = excludedXuiAccount
    ? (db.prepare('SELECT quota_gb FROM xui_clients WHERE id = ?').get(excludeXuiAccount.id).quota_gb || 0)
    : 0;
  const projected = stats.totalCommittedGb - excludedQuota + quotaGb;
  if (projected > reseller.data_quota_gb) {
    const remaining = getRemainingSellableQuotaGb(reseller.data_quota_gb, stats.totalCommittedGb);
    throw new Error(`Quota insuffisant : il ne vous reste que ${format.formatDataSize(remaining, 'fr')} disponibles sur votre quota total.`);
  }
}

module.exports = {
  getActiveClients,
  getAllocatedQuotaSum,
  getRemainingSellableQuotaGb,
  getAllocatedConnectionsSum,
  getResellerLiveUsage,
  getResellerStats,
  assertCanCreateClient,
  assertConnectionsWithinLimit
};
