const fs = require('fs');
const { execFileSync } = require('child_process');
const config = require('../config');

function ensureFiles() {
  fs.mkdirSync(config.ZIVPN_DIR, { recursive: true });
  if (!fs.existsSync(config.ZIVPN_META_FILE)) {
    fs.writeFileSync(config.ZIVPN_META_FILE, '{}');
  }
}

function writeJson(file, value) {
  const tempFile = `${file}.${process.pid}.tmp`;
  let mode = 0o600;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  fs.writeFileSync(tempFile, JSON.stringify(value, null, 2), { mode });
  fs.renameSync(tempFile, file);
}

function readConfig() {
  if (!fs.existsSync(config.ZIVPN_CONFIG_FILE)) {
    throw new Error('ZiVPN ne semble pas installé sur ce serveur (config.json introuvable). Installez-le depuis le panel terminal d\'abord.');
  }
  return JSON.parse(fs.readFileSync(config.ZIVPN_CONFIG_FILE, 'utf8'));
}

function writeConfig(cfg) {
  writeJson(config.ZIVPN_CONFIG_FILE, cfg);
}

function readMeta() {
  ensureFiles();
  return JSON.parse(fs.readFileSync(config.ZIVPN_META_FILE, 'utf8'));
}

function writeMeta(meta) {
  ensureFiles();
  writeJson(config.ZIVPN_META_FILE, meta);
}

function copyMeta(meta) {
  return Object.assign(Object.create(null), meta);
}

function restartService() {
  try {
    execFileSync('systemctl', ['restart', 'zivpn']);
  } catch (error) {
    throw new Error(`Impossible de redémarrer le service ZiVPN : ${error.message}`);
  }
}

function persistAndRestart(nextConfig, previousConfig, nextMeta, previousMeta) {
  try {
    writeConfig(nextConfig);
    if (nextMeta !== undefined) writeMeta(nextMeta);
    restartService();
  } catch (error) {
    try {
      writeConfig(previousConfig);
      if (previousMeta !== undefined) writeMeta(previousMeta);
      restartService();
    } catch (rollbackError) {
      throw new Error(
        `Échec de la modification ZiVPN (${error.message}) et de sa restauration (${rollbackError.message}).`
      );
    }
    throw error;
  }
}

function addPassword(password, { expires, quotaGb } = {}) {
  if (!password || password.length < 3) throw new Error('Mot de passe ZiVPN trop court.');
  const cfg = readConfig();
  cfg.auth = cfg.auth || { mode: 'passwords', config: [] };
  cfg.auth.config = cfg.auth.config || [];
  const previousMeta = readMeta();
  if (cfg.auth.config.includes(password)) {
    throw new Error('Ce mot de passe ZiVPN existe déjà.');
  }
  if (Object.prototype.hasOwnProperty.call(previousMeta, password)) {
    throw new Error('Ce mot de passe ZiVPN existe déjà (compte verrouillé ou inactif).');
  }
  cfg.auth.config.push(password);

  const meta = copyMeta(previousMeta);
  meta[password] = {
    expires: expires || 'never',
    quota_gb: quotaGb == null ? 'unlimited' : String(quotaGb),
    created: new Date().toISOString().slice(0, 10)
  };
  persistAndRestart(cfg, readConfig(), meta, previousMeta);
}

function removePassword(password) {
  const cfg = readConfig();
  cfg.auth.config = (cfg.auth.config || []).filter((p) => p !== password);
  const previousMeta = readMeta();
  const meta = copyMeta(previousMeta);
  delete meta[password];
  persistAndRestart(cfg, readConfig(), meta, previousMeta);
}

// Removes the password from the active auth list but keeps its metadata, so it can be restored later.
function lockPassword(password) {
  const cfg = readConfig();
  cfg.auth.config = (cfg.auth.config || []).filter((p) => p !== password);
  persistAndRestart(cfg, readConfig());
}

function unlockPassword(password) {
  const cfg = readConfig();
  cfg.auth.config = cfg.auth.config || [];
  if (!cfg.auth.config.includes(password)) {
    cfg.auth.config.push(password);
    persistAndRestart(cfg, readConfig());
  }
}

function editMeta(password, { expires, quotaGb }) {
  const meta = copyMeta(readMeta());
  if (!meta[password]) meta[password] = { created: new Date().toISOString().slice(0, 10) };
  if (expires !== undefined) meta[password].expires = expires || 'never';
  if (quotaGb !== undefined) meta[password].quota_gb = quotaGb == null ? 'unlimited' : String(quotaGb);
  writeMeta(meta);
}

// ZiVPN has no separate "username" - the password itself is the identifier, so "changing
// the password" means swapping the key in both the active auth list and the metadata file.
function renamePassword(oldPassword, newPassword) {
  if (!newPassword || newPassword.length < 3) throw new Error('Mot de passe ZiVPN trop court.');
  const cfg = readConfig();
  cfg.auth = cfg.auth || { mode: 'passwords', config: [] };
  cfg.auth.config = cfg.auth.config || [];
  const previousMeta = readMeta();
  if (cfg.auth.config.includes(newPassword) || Object.prototype.hasOwnProperty.call(previousMeta, newPassword)) {
    throw new Error('Ce mot de passe ZiVPN existe déjà.');
  }
  const wasActive = cfg.auth.config.includes(oldPassword);
  cfg.auth.config = cfg.auth.config.filter((p) => p !== oldPassword);
  if (wasActive) cfg.auth.config.push(newPassword);

  const meta = copyMeta(previousMeta);
  meta[newPassword] = previousMeta[oldPassword] || { created: new Date().toISOString().slice(0, 10) };
  delete meta[oldPassword];
  persistAndRestart(cfg, readConfig(), meta, previousMeta);
}

function isActive(password) {
  try {
    const cfg = readConfig();
    return (cfg.auth.config || []).includes(password);
  } catch {
    return false;
  }
}

module.exports = { addPassword, removePassword, lockPassword, unlockPassword, editMeta, renamePassword, isActive, readMeta };
