const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');
const config = require('../config');
const clients = require('../lib/clients');
const mobileAccount = require('../lib/mobileAccount');
const mobileCrypto = require('../lib/mobileCrypto');
const mobileGatewayAuth = require('../lib/mobileGatewayAuth');
const mobileIdentity = require('../lib/mobileIdentity');
const mobileFreeDataStore = require('../lib/mobileFreeDataStore');
const mobileProfileStore = require('../lib/mobileProfileStore');
const mobileRequestCrypto = require('../lib/mobileRequestCrypto');
const xuiAccounts = require('../lib/xuiAccounts');

const router = express.Router();

router.post('/free-data', express.json({ limit: '16kb' }), (req, res) => {
  if (!config.MOBILE_WORKER_SECRET || !config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY
    || !config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY) {
    return res.status(503).json({ error: 'Le service mobile VPS n’est pas configuré.' });
  }
  if (!mobileGatewayAuth.isWorkerAuthorized(req.get('Authorization'))) {
    return res.status(401).json({ error: 'Non autorisé.' });
  }

  let request;
  try {
    request = mobileRequestCrypto.decryptRequest(
      req.body,
      config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY,
      'freedata'
    );
  } catch {
    return res.status(400).json({ error: 'Requête FREE DATA chiffrée invalide.' });
  }

  let installationId;
  let devicePublicKey;
  try {
    installationId = mobileIdentity.normalizeInstallationId(request.installationId);
    if (!installationId) return res.status(400).json({ error: 'ID d’installation requis.' });
    devicePublicKey = validateDevicePublicKey(request.devicePublicKey)
      .export({ format: 'der', type: 'spki' }).toString('base64');
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message });
  }

  let settings;
  try {
    settings = mobileFreeDataStore.getSettings();
  } catch (error) {
    console.error('Échec de lecture des réglages FREE DATA :', error.message);
    return res.status(503).json({ error: 'Le service FREE DATA est indisponible.' });
  }
  const installationIdHash = mobileIdentity.hashInstallationId(installationId);
  const allowedHashes = new Set((settings.installationIds || [])
    .map((id) => mobileIdentity.hashInstallationId(id)));
  if (!allowedHashes.has(installationIdHash)) {
    return res.status(403).json({ error: 'Cet appareil n’est pas autorisé pour FREE DATA.' });
  }
  if (!settings.profile || !Number.isFinite(settings.validUntil) || settings.validUntil <= Date.now()) {
    return res.status(403).json({ error: 'Le profil FREE DATA est absent ou expiré.' });
  }

  const boundDevice = db.prepare(
    'SELECT mobile_public_key FROM mobile_free_data_devices WHERE installation_id_hash = ?'
  ).get(installationIdHash);
  if (boundDevice && boundDevice.mobile_public_key !== devicePublicKey) {
    return res.status(409).json({ error: 'La clé de cette installation a changé. Demande à l’administrateur de réautoriser l’appareil.' });
  }
  if (!boundDevice) {
    db.prepare(`
      INSERT INTO mobile_free_data_devices (installation_id_hash, mobile_public_key)
      VALUES (?, ?)
    `).run(installationIdHash, devicePublicKey);
  } else {
    db.prepare(`
      UPDATE mobile_free_data_devices SET last_seen_at = datetime('now')
      WHERE installation_id_hash = ?
    `).run(installationIdHash);
  }

  try {
    const envelope = mobileCrypto.encryptForDevice(
      { profile: settings.profile, validUntil: settings.validUntil },
      devicePublicKey,
      config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY
    );
    return res.set('Cache-Control', 'no-store').json(envelope);
  } catch (error) {
    console.error('Échec du chiffrement FREE DATA :', error.message);
    return res.status(503).json({ error: 'Impossible de chiffrer le profil FREE DATA.' });
  }
});

function validateDevicePublicKey(value) {
  if (typeof value !== 'string' || value.length > 4096) {
    throw new Error('Clé publique de l’application invalide.');
  }
  const keyBytes = Buffer.from(value, 'base64');
  if (!keyBytes.length || keyBytes.toString('base64') !== value) {
    throw new Error('Clé publique de l’application invalide.');
  }
  const publicKey = crypto.createPublicKey({ key: keyBytes, format: 'der', type: 'spki' });
  if (publicKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyDetails.modulusLength < 2048) {
    throw new Error('La clé de l’application doit être RSA 2048 bits ou supérieure.');
  }
  return publicKey;
}

function getDeviceKey(client, submittedKey) {
  const publicKey = validateDevicePublicKey(submittedKey);
  const canonicalKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  if (client.mobile_public_key && client.mobile_public_key !== canonicalKey) {
    const error = new Error('Cette installation a changé. Demandez au reseller de dissocier puis relier l’application.');
    error.status = 409;
    throw error;
  }
  if (!client.mobile_public_key) {
    const table = client.type === 'xui' ? 'xui_clients' : 'clients';
    db.prepare(`UPDATE ${table} SET mobile_public_key = ? WHERE id = ? AND mobile_public_key IS NULL`)
      .run(canonicalKey, client.id);
    const stored = db.prepare(`SELECT mobile_public_key FROM ${table} WHERE id = ?`).get(client.id);
    if (!stored || stored.mobile_public_key !== canonicalKey) {
      const error = new Error('Une autre installation est déjà associée à ce compte.');
      error.status = 409;
      throw error;
    }
  }
  return canonicalKey;
}

function getAvailableProfileSlots(clientType, accountEngine, inboundProfileSlots, allowedProfiles, preferredSlot) {
  const candidates = clientType === 'ssh'
    ? ['ssh']
    : inboundProfileSlots.length
      ? inboundProfileSlots
      : [accountEngine === 'v2ray' ? 'v2ray1' : accountEngine];
  const seenEngines = new Set();
  const availableSlots = [];
  for (const candidate of [preferredSlot, ...candidates]) {
    const slot = mobileProfileStore.normalizeSlot(candidate);
    if (!slot) continue;
    const engine = mobileProfileStore.engineForSlot(slot);
    if (!allowedProfiles.includes(engine) || seenEngines.has(engine)) continue;
    const template = mobileProfileStore.getTemplate(slot);
    if (!template || template.Engine !== engine) continue;
    seenEngines.add(engine);
    availableSlots.push(slot);
  }
  return availableSlots;
}

async function refreshMobileProfileUsage(client) {
  if (client.type !== 'xui') return;
  await xuiAccounts.refreshUsage({ panelId: client.panel_id || 'default' });
}

router.post('/profile', express.json({ limit: '16kb' }), async (req, res) => {
  if (!config.MOBILE_WORKER_SECRET || !config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY
    || !config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY) {
    return res.status(503).json({ error: 'Le service mobile VPS n’est pas configuré.' });
  }
  if (!mobileGatewayAuth.isWorkerAuthorized(req.get('Authorization'))) {
    return res.status(401).json({ error: 'Non autorisé.' });
  }

  let request;
  try {
    request = mobileRequestCrypto.decryptRequest(
      req.body,
      config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY,
      'profile'
    );
  } catch {
    return res.status(400).json({ error: 'Requête mobile chiffrée invalide.' });
  }

  let installationId;
  try {
    installationId = mobileIdentity.normalizeInstallationId(request.installationId);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!installationId) return res.status(400).json({ error: 'ID d’installation requis.' });

  let client;
  try {
    client = mobileAccount.findLinkedClient(installationId);
  } catch (error) {
    console.error(
      'Échec de résolution du compte mobile :',
      error instanceof Error ? error.message : String(error)
    );
    return res.status(409).json({ error: 'Cette installation est associée à plusieurs comptes.' });
  }
  if (!client) return res.status(404).json({ error: 'Compte mobile introuvable.' });

  let template;
  let profileEngine;
  let profileSlot;
  let inboundProfileSlots = [];
  let inboundProfileSlot;
  let devicePublicKey;
  let password = '';
  let account;
  try {
    if (!['ssh', 'xui'].includes(client.type)) {
      return res.status(409).json({ error: 'Le type de compte associé ne prend pas en charge les profils mobiles.' });
    }
    const storedAccountEngine = client.type === 'xui' ? client.mobile_engine : 'ssh';
    let accountEngine = storedAccountEngine;
    const requestedProfileSlot = request.profileSlot == null
      ? null
      : mobileProfileStore.normalizeSlot(request.profileSlot);
    if (request.profileSlot != null && !requestedProfileSlot) {
      return res.status(400).json({ error: 'Emplacement de profil mobile invalide.' });
    }
    inboundProfileSlots = client.type === 'xui'
      ? xuiAccounts.getPanelMobileProfileSlots(client.panel_id || 'default')
      : [];
    inboundProfileSlot = client.type === 'xui'
      ? inboundProfileSlots.find((slot) => slot.startsWith(accountEngine)) || null
      : null;
    if (inboundProfileSlots.length === 1 && !inboundProfileSlot) {
      inboundProfileSlot = inboundProfileSlots[0];
      accountEngine = mobileProfileStore.engineForSlot(inboundProfileSlot);
    }
    if (client.type === 'xui' && !inboundProfileSlot) {
      return res.status(409).json({
        error: `Aucun profil mobile ${accountEngine.toUpperCase()} n’est associé à ce panel XUI.`
      });
    }
    if (client.type === 'xui' && requestedProfileSlot
      && !inboundProfileSlots.includes(requestedProfileSlot)) {
      return res.status(403).json({ error: 'Ce profil mobile n’est pas associé au panel XUI de ce compte.' });
    }
    profileSlot = requestedProfileSlot
      || inboundProfileSlot
      || (accountEngine === 'v2ray' ? 'v2ray1' : accountEngine);
    if (!profileSlot) return res.status(400).json({ error: 'Emplacement de profil mobile invalide.' });
    profileEngine = mobileProfileStore.engineForSlot(profileSlot);
    if (client.type === 'ssh' && profileEngine !== 'ssh') {
      return res.status(409).json({ error: `Le profil ${profileSlot.toUpperCase()} n’est pas compatible avec ce compte SSH.` });
    }
    if (client.type === 'xui' && !inboundProfileSlots.includes(profileSlot)) {
      return res.status(409).json({ error: `Le profil ${profileSlot.toUpperCase()} n’est pas compatible avec le moteur du compte XUI.` });
    }
    const allowedProfiles = xuiAccounts.getAllowedMobileProfiles({
      mobile_profiles_json: client.mobile_profiles_json,
      protocols: client.reseller_protocols
    });
    if (!allowedProfiles.includes(profileEngine)) {
      return res.status(403).json({ error: 'Ce profil mobile n’est pas autorisé pour le revendeur.' });
    }
    template = mobileProfileStore.getTemplate(profileSlot);
    if (!template) return res.status(503).json({ error: `Le profil mobile ${profileSlot.toUpperCase()} n’est pas configuré par l’administrateur.` });
    if (template.Engine !== profileEngine) {
      return res.status(503).json({ error: 'Le moteur du profil mobile configuré ne correspond pas au compte.' });
    }
    const availableProfileSlots = getAvailableProfileSlots(
      client.type,
      accountEngine,
      inboundProfileSlots,
      allowedProfiles,
      profileSlot
    );
    if (client.type === 'xui') {
      await refreshMobileProfileUsage(client);
      client = mobileAccount.findLinkedClient(installationId);
      if (!client) return res.status(404).json({ error: 'Compte mobile introuvable.' });
      if (client.type !== 'xui') {
        return res.status(409).json({ error: 'L’association mobile a changé pendant la synchronisation.' });
      }
      if (client.mobile_engine !== storedAccountEngine) {
        return res.status(409).json({ error: 'Le moteur mobile du compte a changé pendant la synchronisation.' });
      }
      const currentInboundProfileSlots = xuiAccounts.getPanelMobileProfileSlots(client.panel_id || 'default');
      if (currentInboundProfileSlots.join(',') !== inboundProfileSlots.join(',')) {
        return res.status(409).json({ error: 'La paire de profils associée au panel a changé; mets à jour le profil à nouveau.' });
      }
      const currentProfiles = xuiAccounts.getAllowedMobileProfiles({
        mobile_profiles_json: client.mobile_profiles_json,
        protocols: client.reseller_protocols
      });
      if (!currentInboundProfileSlots.includes(profileSlot)) {
        return res.status(409).json({ error: 'La paire de profils associée au panel a changé; mets à jour le profil à nouveau.' });
      }
      if (!currentProfiles.includes(profileEngine)) {
        return res.status(403).json({ error: 'Ce profil mobile n’est plus autorisé pour le revendeur.' });
      }
    }
    account = mobileAccount.getSnapshot(client);
    if (account.status !== 'active') return res.status(403).json({ error: 'Ce compte est inactif ou expiré.' });
    devicePublicKey = getDeviceKey(client, request.devicePublicKey);
    if (profileEngine === 'ssh') {
      password = clients.getClientPassword(client);
      if (!password) return res.status(503).json({ error: 'Les identifiants SSH du compte sont indisponibles.' });
    } else {
      const clientUuid = await xuiAccounts.getClientUuid(client.email, client.panel_id || 'default');
      template.CoreConfig = mobileProfileStore.bindXuiClientUuid(template.CoreConfig, clientUuid);
    }
  } catch (e) {
    console.error(
      'Échec de préparation du profil mobile :',
      e instanceof Error ? e.message : String(e)
    );
    return res.status(e.status || 503).json({
      error: e.status ? e.message : 'Le service de profil mobile est indisponible.'
    });
  }

  const profile = {
    ...template,
    isLockConfig: template.isLockConfig !== undefined ? template.isLockConfig : false,
    isLockAppSettings: template.isLockAppSettings !== undefined ? template.isLockAppSettings : false,
    LockEditLogin: template.LockEditLogin !== undefined ? template.LockEditLogin : true,
    ConfigAuthData: profileEngine === 'ssh' ? `${client.identifier}@${password}` : ''
  };
  const payload = {
    profile,
    account,
    profileSlot,
    availableProfileSlots
  };

  try {
    const envelope = mobileCrypto.encryptForDevice(
      payload,
      devicePublicKey,
      config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY
    );
    res.set('Cache-Control', 'no-store').json(envelope);
  } catch (error) {
    console.error(
      'Échec du chiffrement du profil mobile :',
      error instanceof Error ? error.message : String(error)
    );
    res.status(503).json({ error: 'Impossible de chiffrer le profil mobile.' });
  }
});

module.exports = {
  router,
  validateDevicePublicKey,
  getDeviceKey,
  getAvailableProfileSlots,
  refreshMobileProfileUsage
};
