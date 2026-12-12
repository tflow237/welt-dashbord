const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');
const config = require('../config');
const clients = require('../lib/clients');
const mobileAccount = require('../lib/mobileAccount');
const mobileCrypto = require('../lib/mobileCrypto');
const mobileGatewayAuth = require('../lib/mobileGatewayAuth');
const mobileIdentity = require('../lib/mobileIdentity');
const mobileProfileStore = require('../lib/mobileProfileStore');

const router = express.Router();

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
    db.prepare('UPDATE clients SET mobile_public_key = ? WHERE id = ? AND mobile_public_key IS NULL')
      .run(canonicalKey, client.id);
    const stored = db.prepare('SELECT mobile_public_key FROM clients WHERE id = ?').get(client.id);
    if (!stored || stored.mobile_public_key !== canonicalKey) {
      const error = new Error('Une autre installation est déjà associée à ce compte.');
      error.status = 409;
      throw error;
    }
  }
  return canonicalKey;
}

router.post('/profile', express.json({ limit: '16kb' }), (req, res) => {
  if (!config.MOBILE_WORKER_SECRET || !config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY) {
    return res.status(503).json({ error: 'Le service mobile VPS n’est pas configuré.' });
  }
  if (!mobileGatewayAuth.isWorkerAuthorized(req.get('Authorization'))) {
    return res.status(401).json({ error: 'Non autorisé.' });
  }

  let installationId;
  try {
    installationId = mobileIdentity.normalizeInstallationId(req.body && req.body.installationId);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!installationId) return res.status(400).json({ error: 'ID d’installation requis.' });

  const client = mobileAccount.findLinkedClient(installationId);
  if (!client || client.type !== 'ssh') return res.status(404).json({ error: 'Compte mobile introuvable.' });

  let template;
  let devicePublicKey;
  let password;
  let account;
  try {
    account = mobileAccount.getSnapshot(client);
    if (account.status !== 'active') return res.status(403).json({ error: 'Ce compte est inactif ou expiré.' });
    template = mobileProfileStore.getTemplate();
    if (!template) return res.status(503).json({ error: 'Aucun profil mobile par défaut n’est configuré.' });
    devicePublicKey = getDeviceKey(client, req.body.devicePublicKey);
    password = clients.getClientPassword(client);
    if (!password) return res.status(503).json({ error: 'Les identifiants SSH du compte sont indisponibles.' });
  } catch (e) {
    return res.status(e.status || 503).json({ error: e.status ? e.message : 'Le service de profil mobile est indisponible.' });
  }

  const profile = {
    ...template,
    isLockConfig: template.isLockConfig !== undefined ? template.isLockConfig : false,
    isLockAppSettings: template.isLockAppSettings !== undefined ? template.isLockAppSettings : false,
    LockEditLogin: template.LockEditLogin !== undefined ? template.LockEditLogin : true,
    ConfigAuthData: `${client.identifier}@${password}`
  };
  const payload = {
    profile,
    account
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

module.exports = { router, validateDevicePublicKey, getDeviceKey };
