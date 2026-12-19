const express = require('express');
const QRCode = require('qrcode');
const db = require('../db/database');
const audit = require('../lib/audit');
const xuiAccounts = require('../lib/xuiAccounts');
const { parseInboundJson, preserveExistingClients, stripInboundStats } = require('../lib/xuiInboundConfig');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAdmin);

function getManagedAccount(clientId) {
  const id = Number(clientId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant de compte XUI invalide.');
  const account = db.prepare(
    'SELECT id, reseller_id, email FROM xui_clients WHERE id = ? AND deleted = 0'
  ).get(id);
  if (!account) throw new Error('Compte XUI introuvable.');
  return account;
}

router.get('/', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let inbounds = [];
  let connectionError = xuiAccounts.getConfigurationError();
  let syncWarning = null;
  if (!connectionError) {
    try {
      const rows = await xuiAccounts.listInbounds();
      inbounds = rows.map((inbound) => ({
        id: inbound.id,
        remark: inbound.remark,
        protocol: inbound.protocol,
        port: inbound.port,
        enable: inbound.enable,
        up: inbound.up,
        down: inbound.down,
        total: inbound.total,
        managedClientsCount: xuiAccounts.countManagedClientsForInbound(inbound.id),
        trafficGb: ((Number(inbound.up) || 0) + (Number(inbound.down) || 0)) / (1024 ** 3),
        configJson: JSON.stringify(stripInboundStats(inbound), null, 2)
      }));
    } catch (error) {
      connectionError = error.message;
    }
    if (!connectionError) {
      try {
        await xuiAccounts.refreshUsage();
      } catch (error) {
        syncWarning = error.message;
      }
    }
  }

  res.render('admin/xui', {
    inbounds,
    managedClientCount: xuiAccounts.countManagedClients(),
    connectionError,
    syncWarning,
    error: req.query.error,
    success: req.query.success
  });
});

router.get('/import-preview', async (req, res) => {
  let groups = [];
  let error = req.query.error || null;
  try {
    groups = await xuiAccounts.getResellerImportPreview();
  } catch (previewError) {
    error = previewError.message;
  }
  res.set('Cache-Control', 'no-store');
  res.render('admin/xui_import', {
    groups,
    error,
    success: req.query.success || null
  });
});

router.post('/import-resellers', async (req, res) => {
  try {
    const result = await xuiAccounts.importResellersByComment(req.body.comments, {
      type: 'admin',
      name: req.session.username
    });
    const message = `${result.importedResellers} revendeur(s) créé(s), ${result.importedClients} compte(s) importé(s). Les nouveaux revendeurs doivent recevoir un mot de passe depuis leur fiche admin.`;
    res.redirect('/admin/xui/import-preview?success=' + encodeURIComponent(message));
  } catch (error) {
    res.redirect('/admin/xui/import-preview?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/edit', async (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    await xuiAccounts.editClient(account.id, account.reseller_id, req.body, {
      type: 'admin',
      name: req.session.username
    });
    res.redirect(`/admin/resellers/${account.reseller_id}?success=` + encodeURIComponent('Compte VLESS mis à jour.'));
  } catch (error) {
    const destination = account ? `/admin/resellers/${account.reseller_id}` : '/admin';
    res.redirect(destination + '?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/toggle', async (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    if (!['true', 'false'].includes(req.body.enabled)) throw new Error('Action de compte invalide.');
    await xuiAccounts.setClientEnabled(
      account.id,
      account.reseller_id,
      req.body.enabled === 'true',
      { type: 'admin', name: req.session.username }
    );
    res.redirect(`/admin/resellers/${account.reseller_id}?success=` + encodeURIComponent('Statut du compte VLESS mis à jour.'));
  } catch (error) {
    const destination = account ? `/admin/resellers/${account.reseller_id}` : '/admin';
    res.redirect(destination + '?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/delete', async (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    await xuiAccounts.deleteClient(account.id, account.reseller_id, {
      type: 'admin',
      name: req.session.username
    });
    res.redirect(`/admin/resellers/${account.reseller_id}?success=` + encodeURIComponent('Compte VLESS supprimé.'));
  } catch (error) {
    const destination = account ? `/admin/resellers/${account.reseller_id}` : '/admin';
    res.redirect(destination + '?error=' + encodeURIComponent(error.message));
  }
});

router.get('/clients/:clientId/links', async (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    const result = await xuiAccounts.getClientLinks(account.id, account.reseller_id);
    const links = await Promise.all(result.links.map(async (url) => ({
      url,
      qrDataUrl: await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 180 })
    })));
    res.set('Cache-Control', 'no-store');
    res.render('reseller/xui_links', {
      role: 'admin',
      backUrl: `/admin/resellers/${account.reseller_id}`,
      email: result.email,
      links,
      error: null
    });
  } catch (error) {
    res.set('Cache-Control', 'no-store');
    res.status(502).render('reseller/xui_links', {
      role: 'admin',
      backUrl: account ? `/admin/resellers/${account.reseller_id}` : '/admin',
      email: account ? account.email : '',
      links: [],
      error: error.message
    });
  }
});

router.post('/inbounds', async (req, res) => {
  try {
    const inbound = parseInboundJson(req.body.inbound_json);
    await xuiAccounts.api.createInbound(inbound);
    audit.log('admin', req.session.username, 'xui_inbound_create',
      `Création de l’inbound XUI "${inbound.remark || inbound.tag || inbound.port || 'nouveau'}"`, null);
    res.redirect('/admin/xui?success=' + encodeURIComponent('Inbound créé dans 3x-ui.'));
  } catch (error) {
    res.redirect('/admin/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/inbounds/:id/edit', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant inbound invalide.');
    const inbound = parseInboundJson(req.body.inbound_json, id);
    const existing = await xuiAccounts.api.getInbound(id);
    if (!existing || typeof existing !== 'object') throw new Error('Inbound introuvable dans 3x-ui.');
    await xuiAccounts.api.updateInbound(id, preserveExistingClients(inbound, existing));
    audit.log('admin', req.session.username, 'xui_inbound_edit',
      `Modification de l’inbound XUI #${id}`, null);
    res.redirect('/admin/xui?success=' + encodeURIComponent('Configuration inbound mise à jour.'));
  } catch (error) {
    res.redirect('/admin/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/inbounds/:id/toggle', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant inbound invalide.');
    if (!['true', 'false'].includes(req.body.enabled)) throw new Error('Action inbound invalide.');
    const enabled = req.body.enabled === 'true';
    await xuiAccounts.api.setInboundEnabled(id, enabled);
    audit.log('admin', req.session.username, 'xui_inbound_toggle',
      `${enabled ? 'Activation' : 'Désactivation'} de l’inbound XUI #${id}`, null);
    res.redirect('/admin/xui?success=' + encodeURIComponent(`Inbound ${enabled ? 'activé' : 'désactivé'}.`));
  } catch (error) {
    res.redirect('/admin/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/inbounds/:id/delete', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant inbound invalide.');
    const managedCount = xuiAccounts.countManagedClientsForInbound(id);
    if (managedCount > 0) {
      throw new Error(`Suppression refusée : ${managedCount} compte(s) revendeur utilisent encore cet inbound.`);
    }
    await xuiAccounts.api.deleteInbound(id);
    audit.log('admin', req.session.username, 'xui_inbound_delete', `Suppression de l’inbound XUI #${id}`, null);
    res.redirect('/admin/xui?success=' + encodeURIComponent('Inbound supprimé.'));
  } catch (error) {
    res.redirect('/admin/xui?error=' + encodeURIComponent(error.message));
  }
});

module.exports = router;
