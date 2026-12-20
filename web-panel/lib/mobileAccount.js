const db = require('../db/database');
const clients = require('./clients');
const mobileIdentity = require('./mobileIdentity');

const BYTES_PER_GB = 1024 ** 3;

function bytesFromGb(value) {
  return value == null ? null : Math.round(value * BYTES_PER_GB);
}

function findLinkedClient(installationId) {
  const normalizedId = mobileIdentity.normalizeInstallationId(installationId);
  if (!normalizedId) return null;
  const idHash = mobileIdentity.hashInstallationId(normalizedId);
  const sshClient = db.prepare(`
    SELECT clients.*, resellers.username AS reseller_name,
      resellers.mobile_profiles_json, resellers.protocols AS reseller_protocols
    FROM clients
    JOIN resellers ON resellers.id = clients.reseller_id
    WHERE clients.mobile_id_hash = ? AND clients.deleted = 0
  `).get(idHash);
  const xuiClient = db.prepare(`
    SELECT xui_clients.*, resellers.username AS reseller_name,
      resellers.mobile_profiles_json, resellers.protocols AS reseller_protocols
    FROM xui_clients
    JOIN resellers ON resellers.id = xui_clients.reseller_id
    WHERE xui_clients.mobile_id_hash = ? AND xui_clients.deleted = 0
  `).get(idHash);
  if (sshClient && xuiClient) {
    throw new Error('Cet ID d’installation est associé à plusieurs comptes.');
  }
  if (xuiClient) {
    return { ...xuiClient, type: 'xui', identifier: xuiClient.email };
  }
  return sshClient;
}

function getSnapshot(client) {
  const usedGb = client.type === 'ssh'
    ? (clients.clientUsageGb(client) || 0)
    : client.type === 'xui'
      ? Number(client.usage_gb) || 0
      : null;
  const quotaGb = client.quota_gb == null ? null : Number(client.quota_gb);
  let status = client.status;
  const today = new Date().toISOString().slice(0, 10);
  if (status === 'active' && client.expiry_date && client.expiry_date < today) status = 'locked_expired';
  if (status === 'active' && quotaGb != null && usedGb != null && usedGb >= quotaGb) status = 'locked_expired';
  return {
    username: client.type === 'xui' ? client.email : client.identifier,
    reseller: client.reseller_name,
    status,
    usedGb,
    usedBytes: bytesFromGb(usedGb),
    quotaGb,
    quotaBytes: bytesFromGb(quotaGb),
    remainingGb: quotaGb == null || usedGb == null ? null : Math.max(0, quotaGb - usedGb),
    remainingBytes: quotaGb == null || usedGb == null
      ? null
      : Math.max(0, bytesFromGb(quotaGb) - bytesFromGb(usedGb)),
    expiresAt: client.expiry_date || null,
    sampledAt: new Date().toISOString()
  };
}

module.exports = { findLinkedClient, getSnapshot };
