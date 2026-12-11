const crypto = require('crypto');

const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function normalizeInstallationId(value) {
  if (value == null || String(value).trim() === '') return null;
  const installationId = String(value).trim();
  if (!INSTALLATION_ID_PATTERN.test(installationId)) {
    throw new Error('ID d’installation invalide. Copiez l’ID affiché dans l’application.');
  }
  return installationId;
}

function hashInstallationId(installationId) {
  return crypto.createHash('sha256').update(installationId, 'utf8').digest('hex');
}

module.exports = {
  normalizeInstallationId,
  hashInstallationId
};
