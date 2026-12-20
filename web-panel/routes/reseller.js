const express = require('express');
const db = require('../db/database');
const quota = require('../lib/quota');
const clientsLib = require('../lib/clients');
const audit = require('../lib/audit');
const connectionInfo = require('../lib/connectionInfo');
const config = require('../config');
const system = require('../lib/system');
const usageShare = require('../lib/usageShare');
const xuiAccounts = require('../lib/xuiAccounts');
const { requireReseller } = require('../middleware/auth');

const router = express.Router();
router.use(requireReseller);

function loadSelf(req) {
  return db.prepare('SELECT * FROM resellers WHERE id = ?').get(req.session.userId);
}

function actorFrom(req) {
  return { type: 'reseller', name: req.session.username };
}

router.get('/live-usage', async (req, res) => {
  const reseller = loadSelf(req);
  if (!reseller) return res.status(404).json({ error: 'Reseller introuvable.' });
  const xuiCount = db.prepare(
    'SELECT COUNT(*) AS count FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
  ).get(reseller.id).count;
  const panelId = xuiAccounts.getPanelId(reseller);
  let onlineXuiEmails = new Set();
  if (xuiCount > 0) {
    if (!xuiAccounts.isConfigured(panelId)) {
      return res.status(503).json({ error: xuiAccounts.getConfigurationError(panelId) });
    }
    try {
      await xuiAccounts.refreshUsage({ panelId });
      onlineXuiEmails = await xuiAccounts.getOnlineEmails(panelId);
    } catch (error) {
      return res.status(503).json({ error: error.message });
    }
  }
  res.set('Cache-Control', 'no-store');
  res.json({
    ...quota.getResellerLiveUsage(reseller, onlineXuiEmails, system.getOnlineSshCounts()),
    maxUsers: reseller.max_users,
    sampledAt: system.getBandwidthSampleTimestamp()
  });
});

router.get('/', async (req, res) => {
  const reseller = loadSelf(req);
  if (!reseller) return res.redirect('/login');
  const panelId = xuiAccounts.getPanelId(reseller);
  const hasXuiAccounts = xuiAccounts.listAccounts(reseller.id).length > 0;
  let xuiSyncWarning = null;
  let onlineXuiEmails = new Set();
  if (hasXuiAccounts) {
    if (!xuiAccounts.isConfigured(panelId)) {
      xuiSyncWarning = xuiAccounts.getConfigurationError(panelId);
    } else {
      try {
        await xuiAccounts.refreshUsage({ panelId });
        onlineXuiEmails = await xuiAccounts.getOnlineEmails(panelId);
      } catch (error) {
        xuiSyncWarning = error.message;
      }
    }
  }
  const xuiAccountsForReseller = xuiAccounts.listAccounts(reseller.id);
  const stats = quota.getResellerStats(reseller, onlineXuiEmails, system.getOnlineSshCounts());
  const clients = stats.clients.map((c) => ({
    ...c,
    usageGb: clientsLib.clientUsageGb(c),
    connectionInfo: connectionInfo.buildConnectionInfo(c),
    password: clientsLib.getClientPassword(c),
    onlineCount: c._online
  })).concat(xuiAccountsForReseller.map((account) => ({
    ...account,
    type: 'xui',
    identifier: account.email,
    usageGb: Number(account.usage_gb) || 0,
    onlineCount: onlineXuiEmails.has(account.email.toLowerCase()) ? 1 : 0,
    connectionInfo: []
  })));
  const deletedClients = clientsLib.getDeletedClients(reseller.id);
  const activity = audit.recentByActor(reseller.id, 'reseller', 10);
  const allowedProtocols = config.PROTOCOLS.filter((p) => JSON.parse(reseller.protocols || '[]').includes(p.key));
  const generatedUsageLink = req.session.generatedUsageLink || null;
  delete req.session.generatedUsageLink;

  res.render('reseller/dashboard', {
    reseller, stats, clients, deletedClients, activity, allowedProtocols,
    xuiSyncWarning,
    xuiMobileEngines: xuiAccounts.getAllowedMobileProfiles(reseller)
      .filter((profile) => profile === 'xray' || profile === 'v2ray'),
    generatedUsageLink,
    error: req.query.error, success: req.query.success
  });
});

router.get('/activity', (req, res) => {
  const reseller = loadSelf(req);
  if (!reseller) return res.redirect('/login');
  const activity = audit.recentByActor(reseller.id, 'reseller', 300);
  res.render('activity', { activity, backUrl: '/reseller' });
});

router.post('/clients', (req, res) => {
  const reseller = loadSelf(req);
  try {
    const result = clientsLib.createClient(reseller.id, req.body, actorFrom(req));
    req.session.generatedUsageLink = {
      clientId: result.id,
      token: result.usageShareToken
    };
    let msg = 'Compte client créé.';
    if (result.password) msg += ` Identifiants — ${req.body.type === 'ssh' ? 'utilisateur' : 'mot de passe'}: ${result.identifier}${req.body.type === 'ssh' ? ' / mdp: ' + result.password : ''}`;
    res.redirect('/reseller?success=' + encodeURIComponent(msg));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/usage-link', (req, res) => {
  const reseller = loadSelf(req);
  const client = reseller && db.prepare(
    'SELECT id, expiry_date FROM clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=' + encodeURIComponent('Compte client introuvable.'));
  try {
    if (usageShare.isExpiredDate(client.expiry_date)) {
      throw new Error('Le compte client est déjà expiré.');
    }
    const token = usageShare.rotateForClient(client.id);
    req.session.generatedUsageLink = { clientId: client.id, token };
    audit.log(
      'reseller',
      req.session.username,
      'client_usage_link_rotate',
      `Création ou renouvellement du lien de consommation du client #${client.id}`,
      reseller.id
    );
    res.redirect('/reseller?success=' + encodeURIComponent('Nouveau lien de consommation créé.'));
  } catch (error) {
    res.redirect('/reseller?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/revoke-usage-link', (req, res) => {
  const reseller = loadSelf(req);
  const client = reseller && db.prepare(
    'SELECT id FROM clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=' + encodeURIComponent('Compte client introuvable.'));
  try {
    usageShare.revokeForClient(client.id);
    audit.log(
      'reseller',
      req.session.username,
      'client_usage_link_revoke',
      `Révocation du lien de consommation du client #${client.id}`,
      reseller.id
    );
    res.redirect('/reseller?success=' + encodeURIComponent('Lien de consommation révoqué.'));
  } catch (error) {
    res.redirect('/reseller?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/edit', (req, res) => {
  const reseller = loadSelf(req);
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND reseller_id = ?').get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=Client introuvable');
  try {
    clientsLib.editClient(client.id, req.body, actorFrom(req));
    res.redirect('/reseller?success=' + encodeURIComponent('Client mis à jour.'));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/delete', (req, res) => {
  const reseller = loadSelf(req);
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND reseller_id = ?').get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=Client introuvable');
  try {
    clientsLib.deleteClient(client.id, actorFrom(req));
    res.redirect('/reseller?success=' + encodeURIComponent('Client supprimé.'));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/reset-usage', (req, res) => {
  const reseller = loadSelf(req);
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND reseller_id = ?').get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=Client introuvable');
  try {
    clientsLib.resetClientUsage(client.id, actorFrom(req));
    res.redirect('/reseller?success=' + encodeURIComponent('Consommation du client réinitialisée.'));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/toggle-lock', (req, res) => {
  const reseller = loadSelf(req);
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND reseller_id = ?').get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=Client introuvable');
  try {
    if (client.status === 'locked_manual') clientsLib.unlockClient(client.id, actorFrom(req));
    else clientsLib.lockClient(client.id, actorFrom(req));
    res.redirect('/reseller?success=' + encodeURIComponent('Statut mis à jour.'));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/password', (req, res) => {
  const reseller = loadSelf(req);
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND reseller_id = ?').get(req.params.clientId, reseller.id);
  if (!client) return res.redirect('/reseller?error=Client introuvable');
  try {
    const newPass = clientsLib.changeClientPassword(client.id, req.body.new_password, actorFrom(req));
    res.redirect('/reseller?success=' + encodeURIComponent('Mot de passe mis à jour : ' + newPass));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

router.post('/change-password', (req, res) => {
  const reseller = loadSelf(req);
  try {
    const { new_password } = req.body;
    if (!new_password || new_password.length < 6) throw new Error('Le mot de passe doit contenir au moins 6 caractères.');
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync(new_password, 10);
    db.prepare('UPDATE resellers SET password_hash = ? WHERE id = ?').run(hash, reseller.id);
    audit.log('reseller', req.session.username, 'reseller_change_password', 'Mot de passe changé', reseller.id);
    res.redirect('/reseller?success=' + encodeURIComponent('Mot de passe mis à jour.'));
  } catch (e) {
    res.redirect('/reseller?error=' + encodeURIComponent(e.message));
  }
});

module.exports = router;
