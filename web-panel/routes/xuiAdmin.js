const express = require('express');
const QRCode = require('qrcode');
const db = require('../db/database');
const audit = require('../lib/audit');
const usageShare = require('../lib/usageShare');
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

function getPanelId(value) {
  const panelId = String(value || 'default');
  if (!xuiAccounts.listPanels().some((panel) => panel.id === panelId)) {
    throw new Error(`Le panel XUI "${panelId}" n’est pas déclaré dans XUI_PANELS_JSON.`);
  }
  return panelId;
}

function getImportNameOverrides(body) {
  const sourceComments = [].concat(body.sourceComments || []);
  const targetNames = [].concat(body.targetNames || []);
  if (sourceComments.length !== targetNames.length) {
    throw new Error('Les noms de revendeurs soumis ne correspondent plus à l’aperçu. Recharge la prévisualisation.');
  }
  const overrides = Object.create(null);
  for (let index = 0; index < sourceComments.length; index += 1) {
    const source = sourceComments[index];
    const target = targetNames[index];
    if (typeof source !== 'string' || typeof target !== 'string'
      || Object.prototype.hasOwnProperty.call(overrides, source)) {
      throw new Error('Les noms de revendeurs soumis sont invalides.');
    }
    overrides[source] = target;
  }
  return overrides;
}

function redirectXuiPage(req, res, key, message, panelId = req.body.panelId) {
  const panelQuery = panelId ? `panelId=${encodeURIComponent(panelId)}&` : '';
  res.redirect(`/admin/xui?${panelQuery}${key}=${encodeURIComponent(message)}`);
}

router.get('/', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const panelOptions = xuiAccounts.listPanels();
  const isNewPanel = req.query.new === '1';
  const defaultPanelId = panelOptions.find((panel) => panel.id === 'default')?.id
    || panelOptions[0]?.id || 'default';
  let panelId;
  let selectionError = null;
  try {
    panelId = getPanelId(req.query.panelId || defaultPanelId);
  } catch (error) {
    panelId = defaultPanelId;
    selectionError = error.message;
  }
  let inbounds = [];
  let connectionError = selectionError || xuiAccounts.getConfigurationError(panelId);
  let panelMobileProfileSlots = [];
  try {
    panelMobileProfileSlots = xuiAccounts.getPanelMobileProfileSlots(panelId);
  } catch (error) {
    panelMobileProfileSlots = [];
    if (!selectionError) selectionError = error.message;
    connectionError = connectionError || error.message;
  }
  let syncWarning = null;
  let onlineClientCount = 0;
  let managedAccounts = [];
  let onlineEmails = new Set();
  if (!connectionError) {
    try {
      const rows = await xuiAccounts.listInbounds(panelId);
      const mobileProfileSlots = xuiAccounts.getInboundMobileProfileSlots(panelId);
      inbounds = rows.map((inbound) => ({
        id: inbound.id,
        remark: inbound.remark,
        protocol: inbound.protocol,
        port: inbound.port,
        mobileProfileSlots: mobileProfileSlots[String(inbound.id)] || [],
        enable: inbound.enable,
        up: inbound.up,
        down: inbound.down,
        total: inbound.total,
        managedClientsCount: xuiAccounts.countManagedClientsForInbound(inbound.id, panelId),
        trafficGb: ((Number(inbound.up) || 0) + (Number(inbound.down) || 0)) / (1024 ** 3),
        configJson: JSON.stringify(stripInboundStats(inbound), null, 2)
      }));
    } catch (error) {
      connectionError = error.message;
    }
    if (!connectionError) {
      try {
        await xuiAccounts.refreshUsage({ panelId });
      } catch (error) {
        syncWarning = error.message;
      }
    }
    try {
      onlineEmails = await xuiAccounts.getOnlineEmails(panelId);
      const managedEmails = db.prepare(
        'SELECT LOWER(email) AS email FROM xui_clients WHERE panel_id = ? AND deleted = 0'
      ).all(panelId).map((row) => row.email);
      onlineClientCount = managedEmails.filter((email) => onlineEmails.has(email)).length;
    } catch (error) {
      syncWarning = syncWarning || error.message;
    }
  }
  managedAccounts = db.prepare(`
    SELECT x.id, x.email, x.quota_gb, x.usage_gb, x.status, x.expiry_date,
           r.username AS reseller_username
    FROM xui_clients x
    LEFT JOIN resellers r ON r.id = x.reseller_id
    WHERE x.panel_id = ? AND x.deleted = 0
    ORDER BY x.created_at DESC
  `).all(panelId).map((account) => ({
    ...account,
    online: onlineEmails.has(String(account.email).toLowerCase())
  }));

  res.render('admin/xui', {
    inbounds,
    panelMobileProfileSlots,
    onlineClientCount,
    managedAccounts,
    managedClientCount: db.prepare('SELECT COUNT(*) AS count FROM xui_clients WHERE panel_id = ? AND deleted = 0')
      .get(panelId).count,
    panelOptions,
    panelId,
    panelSettings: isNewPanel ? {
      id: '',
      name: '',
      url: '',
      allowedHosts: '',
      tlsServerName: '',
      username: '',
      hasToken: false,
      hasPassword: false,
      configured: false
    } : xuiAccounts.getPanelSettings(panelId),
    isNewPanel,
    connectionError,
    syncWarning,
    error: req.query.error,
    success: req.query.success
  });
});

router.get('/import-preview', async (req, res) => {
  let groups = [];
  let syncPreview = null;
  let error = req.query.error || null;
  const panelOptions = xuiAccounts.listPanels();
  const defaultPanelId = panelOptions.find((panel) => panel.id === 'default')?.id
    || panelOptions[0]?.id || 'default';
  let panelId;
  try {
    panelId = getPanelId(req.query.panelId || defaultPanelId);
    groups = await xuiAccounts.getResellerImportPreview(panelId);
    syncPreview = await xuiAccounts.getPanelSyncPreview(panelId);
  } catch (previewError) {
    error = previewError.message;
    panelId = defaultPanelId;
  }
  res.set('Cache-Control', 'no-store');
  res.render('admin/xui_import', {
    groups,
    syncPreview: syncPreview || {
      accounts: [],
      differences: [],
      matchedCount: 0,
      missingCount: 0,
      usageUnavailableCount: 0,
      quotaMismatchCount: 0,
      usageMismatchCount: 0
    },
    panelOptions,
    panelId,
    error,
    success: req.query.success || null
  });
});

router.post('/import-preview/sync', async (req, res) => {
  let panelId;
  try {
    panelId = getPanelId(req.body.panelId);
    const result = await xuiAccounts.refreshUsage({ force: true, panelId });
    audit.log(
      'admin',
      req.session.username,
      'xui_reseller_accounts_sync',
      `Synchronisation forcée des quotas et consommations du panel "${panelId}" : ${result.syncedQuotaCount} quota(s), ${result.syncedUsageCount} consommation(s)`,
      null
    );
    const message = `${result.syncedQuotaCount} quota(s) et ${result.syncedUsageCount} consommation(s) aligné(s) sur 3x-ui.`;
    res.redirect('/admin/xui/import-preview?panelId=' + encodeURIComponent(panelId) + '&success=' + encodeURIComponent(message));
  } catch (error) {
    const panelQuery = panelId || req.body.panelId
      ? 'panelId=' + encodeURIComponent(panelId || req.body.panelId) + '&'
      : '';
    res.redirect(`/admin/xui/import-preview?${panelQuery}error=` + encodeURIComponent(error.message));
  }
});

router.post('/import-resellers', async (req, res) => {
  let panelId;
  try {
    panelId = getPanelId(req.body.panelId);
    const nameOverrides = getImportNameOverrides(req.body);
    const result = await xuiAccounts.importResellersByComment(req.body.comments, {
      type: 'admin',
      name: req.session.username
    }, panelId, nameOverrides);
    const message = `${result.importedResellers} revendeur(s) créé(s), ${result.importedClients} compte(s) importé(s). Les nouveaux revendeurs doivent recevoir un mot de passe depuis leur fiche admin.`;
    res.redirect('/admin/xui/import-preview?panelId=' + encodeURIComponent(panelId) + '&success=' + encodeURIComponent(message));
  } catch (error) {
    const panelQuery = req.body.panelId ? `panelId=${encodeURIComponent(req.body.panelId)}&` : '';
    res.redirect(`/admin/xui/import-preview?${panelQuery}error=` + encodeURIComponent(error.message));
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
    let mobileProfile = null;
    let mobileProfileError = null;
    try {
      mobileProfile = await xuiAccounts.getClientMobileProfile(account.id, account.reseller_id);
      try {
        mobileProfile.qrDataUrl = await QRCode.toDataURL(mobileProfile.coreConfig, {
          errorCorrectionLevel: 'L',
          margin: 1,
          width: 240
        });
      } catch {
        mobileProfile.qrDataUrl = null;
      }
    } catch (error) {
      mobileProfileError = error.message;
    }
    res.set('Cache-Control', 'no-store');
    res.render('reseller/xui_links', {
      role: 'admin',
      backUrl: `/admin/resellers/${account.reseller_id}`,
      email: result.email,
      links,
      mobileProfile,
      mobileProfileError,
      error: null
    });
  } catch (error) {
    res.set('Cache-Control', 'no-store');
    res.status(502).render('reseller/xui_links', {
      role: 'admin',
      backUrl: account ? `/admin/resellers/${account.reseller_id}` : '/admin',
      email: account ? account.email : '',
      links: [],
      mobileProfile: null,
      mobileProfileError: null,
      error: error.message
    });
  }
});

router.post('/clients/:clientId/usage-link', (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    const row = db.prepare(
      'SELECT id, expiry_date FROM xui_clients WHERE id = ? AND deleted = 0'
    ).get(account.id);
    if (usageShare.isExpiredDate(row.expiry_date)) {
      throw new Error('Le compte VLESS est déjà expiré.');
    }
    const token = usageShare.rotateForXuiClient(account.id);
    req.session.generatedUsageLink = { clientId: `xui-${account.id}`, token };
    audit.log(
      'admin',
      req.session.username,
      'xui_usage_link_rotate',
      `Création ou renouvellement du lien de consommation du compte VLESS #${account.id}`,
      account.reseller_id
    );
    res.redirect(`/admin/resellers/${account.reseller_id}?success=` + encodeURIComponent('Nouveau lien de consommation créé.'));
  } catch (error) {
    const destination = account ? `/admin/resellers/${account.reseller_id}` : '/admin';
    res.redirect(destination + '?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/copy-usage-link', (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    const token = usageShare.getTokenForXuiClient(account.id);
    if (!token) throw new Error('Aucun lien de consommation actif. Crée un lien avant de le copier.');
    req.session.generatedUsageLink = { clientId: `xui-${account.id}`, token };
    res.redirect(`/admin/resellers/${account.reseller_id}?success=` + encodeURIComponent('Lien de consommation prêt à être copié.'));
  } catch (error) {
    const destination = account ? `/admin/resellers/${account.reseller_id}` : '/admin';
    res.redirect(destination + '?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/revoke-usage-link', (req, res) => {
  let account;
  try {
    account = getManagedAccount(req.params.clientId);
    usageShare.revokeForXuiClient(account.id);
    audit.log(
      'admin',
      req.session.username,
      'xui_usage_link_revoke',
      `Révocation du lien de consommation du compte VLESS #${account.id}`,
      account.reseller_id
    );
    res.redirect(`/admin/resellers/${account.reseller_id}?success=` + encodeURIComponent('Lien de consommation révoqué.'));
  } catch (error) {
    const destination = account ? `/admin/resellers/${account.reseller_id}` : '/admin';
    res.redirect(destination + '?error=' + encodeURIComponent(error.message));
  }
});

router.post('/settings', async (req, res) => {
  const selectedPanelId = String(req.query.panelId || '');
  const isNewPanel = req.query.new === '1';
  try {
    const panelId = String(req.body.panelId || 'default');
    if (!isNewPanel && selectedPanelId) {
      const selectedSettings = xuiAccounts.getPanelSettings(selectedPanelId);
      if (selectedSettings.configured && panelId !== selectedPanelId) {
        throw new Error('L’identifiant d’un panel configuré est fixe. Utilise « Ajouter un panel » pour en créer un autre.');
      }
    }
    if (isNewPanel && xuiAccounts.listPanels().some((panel) => panel.id === panelId && panel.configured)) {
      throw new Error('Cet identifiant correspond déjà à un panel configuré.');
    }
    const result = await xuiAccounts.savePanelSettings(req.body, {
      type: 'admin',
      name: req.session.username
    });
    const message = result.synced
      ? `Connexion 3x-ui vérifiée; ${result.inboundCount} inbound(s) détecté(s) et trafic synchronisé.`
      : `Connexion 3x-ui vérifiée; ${result.inboundCount} inbound(s) détecté(s).`;
    redirectXuiPage(req, res, 'success', message, panelId);
  } catch (error) {
    if (isNewPanel) {
      res.redirect('/admin/xui?new=1&error=' + encodeURIComponent(error.message));
    } else {
      redirectXuiPage(req, res, 'error', error.message, selectedPanelId || req.body.panelId);
    }
  }
});

router.post('/sync', async (req, res) => {
  let panelId;
  try {
    panelId = getPanelId(req.body.panelId);
    const result = await xuiAccounts.refreshUsage({ force: true, panelId });
    audit.log(
      'admin',
      req.session.username,
      'xui_quota_sync_now',
      `Synchronisation forcée des quotas du panel "${panelId}" : ${result.syncedQuotaCount} compte(s) mis à jour`,
      null
    );
    redirectXuiPage(
      req,
      res,
      'success',
      `${result.syncedQuotaCount} quota(s) TFLOW synchronisé(s) depuis 3x-ui.`,
      panelId
    );
  } catch (error) {
    redirectXuiPage(req, res, 'error', error.message, panelId || req.body.panelId);
  }
});

router.post('/inbounds', async (req, res) => {
  try {
    const panelId = getPanelId(req.body.panelId);
    const inbound = parseInboundJson(req.body.inbound_json);
    await xuiAccounts.getApi(panelId).createInbound(inbound);
    audit.log('admin', req.session.username, 'xui_inbound_create',
      `Création de l’inbound XUI "${inbound.remark || inbound.tag || inbound.port || 'nouveau'}"`, null);
    res.redirect('/admin/xui?panelId=' + encodeURIComponent(panelId) + '&success=' + encodeURIComponent('Inbound créé dans 3x-ui.'));
  } catch (error) {
    redirectXuiPage(req, res, 'error', error.message);
  }
});

router.post('/inbounds/:id/mobile-profile', async (req, res) => {
  let panelId = String(req.body.panelId || 'default');
  try {
    panelId = getPanelId(panelId);
    const inboundId = Number(req.params.id);
    const inbounds = await xuiAccounts.listInbounds(panelId);
    const inbound = inbounds.find((item) => Number(item.id) === inboundId);
    if (!inbound || String(inbound.protocol || '').toLowerCase() !== 'vless') {
      throw new Error('La sélection d’un profil mobile est disponible uniquement pour les inbounds VLESS.');
    }
    const profileSlots = [
      req.body.profileSlot1,
      req.body.profileSlot2
    ];
    if (req.body.profileSlot && !profileSlots.includes(req.body.profileSlot)) {
      profileSlots[0] = req.body.profileSlot;
    }
    const savedProfileSlots = xuiAccounts.setInboundMobileProfileSlots(
      panelId,
      inboundId,
      profileSlots
    );
    audit.log(
      'admin',
      req.session.username,
      'xui_inbound_mobile_profile',
      `Profils mobiles ${savedProfileSlots.join(', ') || 'automatique'} attribués à l’inbound ${inboundId} du panel ${panelId}`,
      null
    );
    redirectXuiPage(req, res, 'success', 'Profils mobiles de l’inbound mis à jour.', panelId);
  } catch (error) {
    redirectXuiPage(req, res, 'error', error.message, panelId);
  }
});

router.post('/inbounds/:id/edit', async (req, res) => {
  try {
    const panelId = getPanelId(req.body.panelId);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant inbound invalide.');
    const inbound = parseInboundJson(req.body.inbound_json, id);
    const panelApi = xuiAccounts.getApi(panelId);
    const existing = await panelApi.getInbound(id);
    if (!existing || typeof existing !== 'object') throw new Error('Inbound introuvable dans 3x-ui.');
    await panelApi.updateInbound(id, preserveExistingClients(inbound, existing));
    audit.log('admin', req.session.username, 'xui_inbound_edit',
      `Modification de l’inbound XUI #${id}`, null);
    res.redirect('/admin/xui?panelId=' + encodeURIComponent(panelId) + '&success=' + encodeURIComponent('Configuration inbound mise à jour.'));
  } catch (error) {
    redirectXuiPage(req, res, 'error', error.message);
  }
});

router.post('/inbounds/:id/toggle', async (req, res) => {
  try {
    const panelId = getPanelId(req.body.panelId);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant inbound invalide.');
    if (!['true', 'false'].includes(req.body.enabled)) throw new Error('Action inbound invalide.');
    const enabled = req.body.enabled === 'true';
    await xuiAccounts.getApi(panelId).setInboundEnabled(id, enabled);
    audit.log('admin', req.session.username, 'xui_inbound_toggle',
      `${enabled ? 'Activation' : 'Désactivation'} de l’inbound XUI #${id}`, null);
    res.redirect('/admin/xui?panelId=' + encodeURIComponent(panelId) + '&success=' + encodeURIComponent(`Inbound ${enabled ? 'activé' : 'désactivé'}.`));
  } catch (error) {
    redirectXuiPage(req, res, 'error', error.message);
  }
});

router.post('/inbounds/:id/delete', async (req, res) => {
  try {
    const panelId = getPanelId(req.body.panelId);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant inbound invalide.');
    const managedCount = xuiAccounts.countManagedClientsForInbound(id, panelId);
    if (managedCount > 0) {
      throw new Error(`Suppression refusée : ${managedCount} compte(s) revendeur utilisent encore cet inbound.`);
    }
    await xuiAccounts.getApi(panelId).deleteInbound(id);
    audit.log('admin', req.session.username, 'xui_inbound_delete', `Suppression de l’inbound XUI #${id}`, null);
    res.redirect('/admin/xui?panelId=' + encodeURIComponent(panelId) + '&success=' + encodeURIComponent('Inbound supprimé.'));
  } catch (error) {
    redirectXuiPage(req, res, 'error', error.message);
  }
});

module.exports = router;
