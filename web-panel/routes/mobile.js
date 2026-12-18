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
const mobileRequestCrypto = require('../lib/mobileRequestCrypto');
const xuiAccounts = require('../lib/xuiAccounts');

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
  let devicePublicKey;
  let password = '';
  let account;
  try {
    template = mobileProfileStore.getTemplate();
    if (!template) return res.status(503).json({ error: 'Aucun profil mobile par défaut n’est configuré.' });
    const usesCore = template.Engine === 'xray' || template.Engine === 'v2ray';
    if (client.type === 'xui' && !usesCore) {
      return res.status(409).json({ error: 'Un compte 3x-ui doit utiliser le moteur Xray ou V2Ray.' });
    }
    if (client.type !== 'xui' && usesCore) {
      return res.status(409).json({ error: 'Associez l’application à un compte 3x-ui pour obtenir son UUID VLESS.' });
    }
    if (template.Engine === 'ssh' && client.type !== 'ssh') {
      return res.status(409).json({ error: 'Le compte mobile associé ne prend pas en charge les profils SSH.' });
    }
    if (client.type === 'xui') {
      await xuiAccounts.refreshUsage();
      client = mobileAccount.findLinkedClient(installationId);
      if (!client) return res.status(404).json({ error: 'Compte mobile introuvable.' });
      if (client.type !== 'xui') {
        return res.status(409).json({ error: 'L’association mobile a changé pendant la synchronisation.' });
      }
    }
    account = mobileAccount.getSnapshot(client);
    if (account.status !== 'active') return res.status(403).json({ error: 'Ce compte est inactif ou expiré.' });
    devicePublicKey = getDeviceKey(client, request.devicePublicKey);
    if (template.Engine === 'ssh') {
      password = clients.getClientPassword(client);
      if (!password) return res.status(503).json({ error: 'Les identifiants SSH du compte sont indisponibles.' });
    } else {
      const clientUuid = await xuiAccounts.getClientUuid(client.email);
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
    ConfigAuthData: template.Engine === 'ssh' ? `${client.identifier}@${password}` : ''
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
