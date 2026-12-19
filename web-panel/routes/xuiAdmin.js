const express = require('express');
const audit = require('../lib/audit');
const xuiAccounts = require('../lib/xuiAccounts');
const { parseInboundJson, preserveExistingClients, stripInboundStats } = require('../lib/xuiInboundConfig');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAdmin);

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
