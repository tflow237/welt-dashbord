const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const quota = require('../lib/quota');
const clientsLib = require('../lib/clients');
const audit = require('../lib/audit');
const connectionInfo = require('../lib/connectionInfo');
const config = require('../config');
const system = require('../lib/system');
const mobileProfileStore = require('../lib/mobileProfileStore');
const mobileFreeDataStore = require('../lib/mobileFreeDataStore');
const usageShare = require('../lib/usageShare');
const xuiAccounts = require('../lib/xuiAccounts');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAdmin);

function actorFrom(req) {
  return { type: 'admin', name: req.session.username };
}

async function loadXuiPanelOptions() {
  return Promise.all(xuiAccounts.listPanels().map(async (panel) => {
    let error = panel.error || xuiAccounts.getConfigurationError(panel.id);
    let vlessInbounds = [];
    if (!error) {
      try {
        vlessInbounds = await xuiAccounts.listEnabledVlessInbounds(panel.id);
      } catch (loadError) {
        error = loadError.message;
      }
    }
    return { ...panel, error, vlessInbounds };
  }));
}

function parseMobileProfiles(input) {
  const selected = [].concat(input || []);
  const allowed = new Set(config.MOBILE_PROFILE_TYPES.map((profile) => profile.key));
  if (selected.some((profile) => typeof profile !== 'string' || !allowed.has(profile))) {
    throw new Error('Un profil mobile sélectionné est invalide.');
  }
  return [...new Set(selected)];
}

router.get('/live-usage', async (req, res) => {
  let onlineXuiEmails = new Map();
  if (xuiAccounts.countManagedClients() > 0) {
    try {
      await xuiAccounts.refreshUsage();
      onlineXuiEmails = await xuiAccounts.getOnlineEmailsByPanel();
    } catch (error) {
      return res.status(503).json({ error: error.message });
    }
  }
  const resellers = db.prepare('SELECT * FROM resellers ORDER BY created_at DESC').all();
  const onlineSshCounts = system.getOnlineSshCounts();
  const liveResellers = resellers.map((reseller) => ({
    id: reseller.id,
    maxUsers: reseller.max_users,
    ...quota.getResellerLiveUsage(reseller, onlineXuiEmails, onlineSshCounts)
  }));
  res.set('Cache-Control', 'no-store');
  res.json({
    consumedTotalGb: liveResellers.reduce((total, reseller) => total + reseller.consumedTotalGb, 0),
    onlineClientCount: liveResellers.reduce((total, reseller) => total + reseller.onlineClientCount, 0),
    resellers: liveResellers.map(({ id, maxUsers, onlineClientCount, consumedTotalGb, dataQuotaGb, remainingQuotaGb }) => ({
      id, maxUsers, onlineClientCount, consumedTotalGb, dataQuotaGb, remainingQuotaGb
    })),
    sampledAt: system.getBandwidthSampleTimestamp()
  });
});

router.get('/resellers/:id/live-usage', async (req, res) => {
  let onlineXuiEmails = new Set();
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(req.params.id);
  if (!reseller) return res.status(404).json({ error: 'Reseller introuvable.' });
  const panelId = xuiAccounts.getPanelId(reseller);
  const hasXuiClients = db.prepare(
    'SELECT COUNT(*) AS count FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
  ).get(reseller.id).count > 0;
  if (hasXuiClients) {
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
  const onlineSshCounts = system.getOnlineSshCounts();
  res.set('Cache-Control', 'no-store');
  res.json({
    ...quota.getResellerLiveUsage(reseller, onlineXuiEmails, onlineSshCounts),
    maxUsers: reseller.max_users,
    sampledAt: system.getBandwidthSampleTimestamp()
  });
});

router.get('/', async (req, res) => {
  const resellers = db.prepare('SELECT * FROM resellers ORDER BY created_at DESC').all();
  let onlineXuiEmails = new Map();
  let xuiSyncWarning = null;
  if (xuiAccounts.countManagedClients() > 0) {
    try {
      await xuiAccounts.refreshUsage();
      onlineXuiEmails = await xuiAccounts.getOnlineEmailsByPanel();
    } catch (error) {
      xuiSyncWarning = error.message;
    }
  }
  const onlineSshCounts = system.getOnlineSshCounts();
  const enriched = resellers.map((r) => ({
    ...r,
    stats: quota.getResellerStats(r, onlineXuiEmails, onlineSshCounts)
  }));
  const activity = audit.recent(null, 10);
  const xuiPanels = await loadXuiPanelOptions();
  res.render('admin/dashboard', {
    resellers: enriched, protocols: config.PROTOCOLS, mobileProfileTypes: config.MOBILE_PROFILE_TYPES, activity,
    xuiPanels, defaultXuiPanelId: xuiPanels.find((panel) => panel.id === 'default')?.id || xuiPanels[0]?.id || '',
    xuiSyncWarning,
    serverMetrics: systemInfo.getServerMetrics(),
    error: req.query.error, success: req.query.success
  });
});

router.get('/activity', (req, res) => {
  const activity = audit.recent(null, 300);
  res.render('activity', { activity, backUrl: '/admin' });
});

router.get('/mobile-profile', (req, res) => {
  const requestedSlot = req.query.slot || req.query.engine || 'xray1';
  const profileSlot = mobileProfileStore.normalizeSlot(requestedSlot) || 'xray1';
  const engine = mobileProfileStore.engineForSlot(profileSlot);
  const profileOptions = [{ slot: 'ssh', label: 'SSH' }];
  for (const panel of xuiAccounts.listPanels()) {
    for (const slot of [`xray${panel.profileIndex}`, `v2ray${panel.profileIndex}`]) {
      profileOptions.push({
        slot,
        label: `${slot.toUpperCase()} · ${panel.name}`
      });
    }
  }
  res.render('admin/mobile_profile', {
    profile: mobileProfileStore.getTemplate(profileSlot) || mobileProfileStore.defaultTemplate(engine),
    profileConfigured: mobileProfileStore.isConfigured(profileSlot),
    profileSlot,
    profileOptions,
    selectedEngine: engine,
    freeDataSettings: mobileFreeDataStore.getSettings(),
    storageKeyConfigured: mobileProfileStore.isStorageKeyConfigured(),
    error: req.query.error,
    success: req.query.success
  });
});

router.post('/mobile-free-data', (req, res) => {
  try {
    let profile;
    try {
      profile = JSON.parse(String(req.body.profile_json || ''));
    } catch {
      throw new Error('La configuration FREE DATA doit être un objet JSON valide.');
    }
    if (typeof req.body.durationMinutes !== 'string' || !/^\d+$/.test(req.body.durationMinutes)) {
      throw new Error('La durée FREE DATA doit être comprise entre 5 et 1440 minutes.');
    }
    const installationIds = String(req.body.installation_ids || '')
      .split(/\r?\n/).map((id) => id.trim()).filter(Boolean);
    const settings = mobileFreeDataStore.saveSettings({
      profile,
      installationIds,
      durationMinutes: Number(req.body.durationMinutes)
    });
    audit.log('admin', req.session.username, 'mobile_free_data_update',
      `Profil FREE DATA mis à jour pour ${settings.installationIds.length} appareil(s)`);
    res.redirect('/admin/mobile-profile?success=' +
      encodeURIComponent(`FREE DATA enregistré pour ${settings.installationIds.length} appareil(s).`));
  } catch (error) {
    res.redirect('/admin/mobile-profile?error=' + encodeURIComponent(error.message));
  }
});

router.post('/mobile-profile', (req, res) => {
  try {
    const rawTemplate = req.body.profile_json;
    let template;
    if (typeof rawTemplate === 'string') {
      if (!rawTemplate.trim() || rawTemplate.length > 16 * 1024) {
        throw new Error('Le modèle JSON est vide ou dépasse 16 Ko.');
      }
      try {
        template = JSON.parse(rawTemplate);
      } catch {
        throw new Error('Le modèle mobile doit être un JSON valide.');
      }
    } else {
      template = mobileProfileStore.createTemplateFromForm(req.body);
    }
    const profileSlot = mobileProfileStore.normalizeSlot(req.body.profileSlot)
      || (template.Engine === 'v2ray' ? 'v2ray1' : template.Engine);
    mobileProfileStore.saveTemplate(template, profileSlot);
    audit.log('admin', req.session.username, 'mobile_profile_update',
      `Configuration mobile ${profileSlot.toUpperCase()} mise à jour`);
    res.redirect('/admin/mobile-profile?slot=' + encodeURIComponent(profileSlot) +
      '&success=' + encodeURIComponent('Modèle mobile enregistré et chiffré.'));
  } catch (e) {
    const profileSlot = mobileProfileStore.normalizeSlot(req.body.profileSlot) || 'xray';
    res.redirect('/admin/mobile-profile?slot=' + profileSlot + '&error=' + encodeURIComponent(e.message));
  }
});

router.post('/resellers', async (req, res) => {
  try {
    const { username, password, max_users, data_quota_gb, expiry_date, notes } = req.body;
    const protocols = [].concat(req.body.protocols || []);
    const mobileProfiles = parseMobileProfiles(req.body.mobileProfiles);
    const xuiPanelId = String(req.body.xuiPanelId || 'default');
    if (!username || !password) throw new Error('Nom d\'utilisateur et mot de passe requis.');
    if (!xuiAccounts.listPanels().some((panel) => panel.id === xuiPanelId)) {
      throw new Error(`Le panel XUI "${xuiPanelId}" n’est pas déclaré dans XUI_PANELS_JSON.`);
    }

    const allowedInboundIds = protocols.includes('xui')
      ? await xuiAccounts.validateEnabledVlessInboundIds(req.body.inboundIds, { panelId: xuiPanelId })
      : [];
    const hash = bcrypt.hashSync(password, 10);
    const info = db.prepare(`
      INSERT INTO resellers (
        username, password_hash, data_quota_gb, max_users, protocols,
        allowed_inbound_ids_json, xui_panel_id, mobile_profiles_json, expiry_date, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      username,
      hash,
      data_quota_gb === '' ? null : parseFloat(data_quota_gb),
      parseInt(max_users, 10) || 10,
      JSON.stringify(protocols),
      JSON.stringify(allowedInboundIds),
      xuiPanelId,
      JSON.stringify(mobileProfiles),
      expiry_date || null,
      notes || ''
    );

    audit.log('admin', req.session.username, 'reseller_create', `Création du reseller "${username}"`, info.lastInsertRowid);
    res.redirect('/admin?success=' + encodeURIComponent('Reseller créé avec succès.'));
  } catch (e) {
    res.redirect('/admin?error=' + encodeURIComponent(e.message));
  }
});

router.get('/resellers/:id', async (req, res) => {
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(req.params.id);
  if (!reseller) return res.redirect('/admin?error=Reseller introuvable');
  const resellerPanelId = xuiAccounts.getPanelId(reseller);
  const hasXuiAccounts = xuiAccounts.listAccounts(reseller.id).length > 0;
  let xuiSyncWarning = null;
  let onlineXuiEmails = new Set();
  if (hasXuiAccounts) {
    if (!xuiAccounts.isConfigured(resellerPanelId)) {
      xuiSyncWarning = xuiAccounts.getConfigurationError(resellerPanelId);
    } else {
      try {
        await xuiAccounts.refreshUsage({ panelId: resellerPanelId });
        onlineXuiEmails = await xuiAccounts.getOnlineEmails(resellerPanelId);
      } catch (error) {
        xuiSyncWarning = error.message;
      }
    }
  }
  const xuiAccountsForReseller = xuiAccounts.listAccounts(reseller.id);
  const stats = quota.getResellerStats(reseller, onlineXuiEmails, system.getOnlineSshCounts());
  const clientsWithUsage = stats.clients.map((c) => ({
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
  const activity = audit.recent(reseller.id, 10);
  const xuiPanels = await loadXuiPanelOptions();
  const generatedUsageLink = req.session.generatedUsageLink || null;
  delete req.session.generatedUsageLink;
  res.render('admin/reseller_detail', {
    reseller, stats, clients: clientsWithUsage, deletedClients, activity, protocols: config.PROTOCOLS,
    mobileProfileTypes: config.MOBILE_PROFILE_TYPES,
    xuiSyncWarning,
    generatedUsageLink,
    xuiMobileEngines: xuiAccounts.getAllowedMobileProfiles(reseller)
      .filter((profile) => profile === 'xray' || profile === 'v2ray'),
    xuiPanels, currentXuiPanelId: resellerPanelId,
    error: req.query.error, success: req.query.success
  });
});

router.post('/resellers/:id/edit', async (req, res) => {
  const id = req.params.id;
  try {
    const { max_users, data_quota_gb, expiry_date, notes, new_password } = req.body;
    const protocols = [].concat(req.body.protocols || []);
    const mobileProfiles = parseMobileProfiles(req.body.mobileProfiles);
    const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(id);
    if (!reseller) throw new Error('Reseller introuvable.');
    const xuiPanelId = String(req.body.xuiPanelId || 'default');
    if (!xuiAccounts.listPanels().some((panel) => panel.id === xuiPanelId)) {
      throw new Error(`Le panel XUI "${xuiPanelId}" n’est pas déclaré dans XUI_PANELS_JSON.`);
    }
    const hasXuiAccounts = xuiAccounts.listAccounts(reseller.id).length > 0;
    if (hasXuiAccounts && xuiPanelId !== xuiAccounts.getPanelId(reseller)) {
      throw new Error('Le panel XUI ne peut pas être modifié tant que le revendeur possède des comptes VLESS.');
    }
    const allowedInboundIds = protocols.includes('xui')
      ? await xuiAccounts.validateEnabledVlessInboundIds(req.body.inboundIds, { panelId: xuiPanelId })
      : [];

    db.prepare(`
      UPDATE resellers
      SET max_users = ?, data_quota_gb = ?, protocols = ?, allowed_inbound_ids_json = ?,
          xui_panel_id = ?, mobile_profiles_json = ?, expiry_date = ?, notes = ?
      WHERE id = ?
    `).run(
      parseInt(max_users, 10) || 10,
      data_quota_gb === '' ? null : parseFloat(data_quota_gb),
      JSON.stringify(protocols),
      JSON.stringify(allowedInboundIds),
      xuiPanelId,
      JSON.stringify(mobileProfiles),
      expiry_date || null,
      notes || '',
      id
    );

    if (new_password) {
      const hash = bcrypt.hashSync(new_password, 10);
      db.prepare('UPDATE resellers SET password_hash = ? WHERE id = ?').run(hash, id);
      db.prepare('UPDATE resellers SET password_setup_required = 0 WHERE id = ?').run(id);
    }

    audit.log('admin', req.session.username, 'reseller_edit', 'Paramètres du reseller mis à jour' + (new_password ? ' (mot de passe changé)' : ''), id);
    res.redirect(`/admin/resellers/${id}?success=` + encodeURIComponent('Reseller mis à jour.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${id}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/resellers/:id/toggle-lock', async (req, res) => {
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(req.params.id);
  if (!reseller) return res.redirect('/admin?error=' + encodeURIComponent('Reseller introuvable.'));
  const newStatus = reseller.status === 'active' ? 'locked_manual' : 'active';
  if (newStatus === 'active' && reseller.password_setup_required) {
    return res.redirect(`/admin/resellers/${reseller.id}?error=` +
      encodeURIComponent('Définis un mot de passe avant d’activer l’accès de ce revendeur.'));
  }
  db.prepare('UPDATE resellers SET status = ? WHERE id = ?').run(newStatus, reseller.id);
  audit.log('admin', req.session.username, 'reseller_toggle_lock',
    `Reseller "${reseller.username}" ${newStatus === 'active' ? 'déverrouillé' : 'verrouillé'} manuellement`, reseller.id);

  const activeClients = db.prepare('SELECT * FROM clients WHERE reseller_id = ? AND deleted = 0').all(reseller.id);
  for (const c of activeClients) {
    try {
      if (newStatus === 'locked_manual') clientsLib.lockClient(c.id, actorFrom(req));
      else if (c.status !== 'locked_manual') clientsLib.unlockClient(c.id, actorFrom(req));
    } catch { /* keep going even if one account fails */ }
  }
  const xuiCount = db.prepare('SELECT COUNT(*) AS count FROM xui_clients WHERE reseller_id = ? AND deleted = 0')
    .get(reseller.id).count;
  if (xuiCount > 0) {
    try {
      await xuiAccounts.syncResellerStatus(reseller.id, newStatus, actorFrom(req));
    } catch (error) {
      return res.redirect(`/admin/resellers/${reseller.id}?error=` +
        encodeURIComponent(`Statut enregistré, mais synchronisation XUI incomplète : ${error.message}`));
    }
  }
  res.redirect(`/admin/resellers/${reseller.id}?success=` + encodeURIComponent('Statut du reseller mis à jour.'));
});

router.post('/resellers/:id/delete', async (req, res) => {
  const id = req.params.id;
  try {
    const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(id);
    if (!reseller) throw new Error('Reseller introuvable.');
    const activeClients = db.prepare('SELECT * FROM clients WHERE reseller_id = ? AND deleted = 0').all(id);
    for (const c of activeClients) {
      clientsLib.deleteClient(c.id, actorFrom(req));
    }
    const xuiCount = db.prepare('SELECT COUNT(*) AS count FROM xui_clients WHERE reseller_id = ?')
      .get(id).count;
    if (xuiCount > 0) await xuiAccounts.deleteAllForReseller(id);
    db.prepare('DELETE FROM resellers WHERE id = ?').run(id);
    audit.log('admin', req.session.username, 'reseller_delete', `Suppression du reseller "${reseller ? reseller.username : id}" et de tous ses comptes`, null);
    res.redirect('/admin?success=' + encodeURIComponent('Reseller et ses comptes supprimés.'));
  } catch (e) {
    res.redirect('/admin?error=' + encodeURIComponent(e.message));
  }
});

router.post('/resellers/delete-all', async (req, res) => {
  if (String(req.body.confirm || '').trim() !== 'SUPPRIMER TOUS') {
    return res.redirect('/admin?error=' + encodeURIComponent('Confirmation globale incorrecte.'));
  }

  try {
    const resellers = db.prepare('SELECT * FROM resellers').all();
    if (!resellers.length) {
      return res.redirect('/admin?success=' + encodeURIComponent('Il ne reste aucun revendeur à supprimer.'));
    }

    const panelIds = new Set();
    for (const reseller of resellers) {
      const xuiCount = db.prepare(
        'SELECT COUNT(*) AS count FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
      ).get(reseller.id).count;
      if (xuiCount > 0) panelIds.add(xuiAccounts.getPanelId(reseller));
    }

    for (const panelId of panelIds) {
      if (!xuiAccounts.isConfigured(panelId)) {
        throw new Error(`Le panel 3X-UI "${panelId}" n’est pas utilisable: ${xuiAccounts.getConfigurationError(panelId)}`);
      }
    }

    let deletedResellers = 0;
    let deletedXuiAccounts = 0;
    for (const reseller of resellers) {
      const sshClients = db.prepare(
        'SELECT id FROM clients WHERE reseller_id = ? AND deleted = 0'
      ).all(reseller.id);
      for (const client of sshClients) {
        clientsLib.deleteClient(client.id, actorFrom(req));
      }

      const xuiCount = db.prepare(
        'SELECT COUNT(*) AS count FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
      ).get(reseller.id).count;
      if (xuiCount > 0) {
        await xuiAccounts.deleteAllForReseller(reseller.id);
        deletedXuiAccounts += xuiCount;
      }

      db.prepare('DELETE FROM resellers WHERE id = ?').run(reseller.id);
      audit.log('admin', req.session.username, 'reseller_delete_all',
        `Suppression globale du revendeur "${reseller.username}"`, reseller.id);
      deletedResellers += 1;
    }

    res.redirect('/admin?success=' + encodeURIComponent(
      `${deletedResellers} revendeur(s) supprimé(s); ${deletedXuiAccounts} compte(s) 3X-UI supprimé(s).`
    ));
  } catch (error) {
    res.redirect('/admin?error=' + encodeURIComponent(error.message));
  }
});

router.post('/change-password', (req, res) => {
  try {
    const { new_password } = req.body;
    if (!new_password || new_password.length < 6) throw new Error('Le mot de passe doit contenir au moins 6 caractères.');
    const hash = bcrypt.hashSync(new_password, 10);
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hash, req.session.userId);
    audit.log('admin', req.session.username, 'admin_change_password', 'Mot de passe admin changé', null);
    res.redirect('/admin?success=' + encodeURIComponent('Mot de passe admin mis à jour.'));
  } catch (e) {
    res.redirect('/admin?error=' + encodeURIComponent(e.message));
  }
});

router.post('/resellers/:id/clients', (req, res) => {
  const resellerId = req.params.id;
  try {
    const client = clientsLib.createClient(resellerId, req.body, actorFrom(req));
    req.session.generatedUsageLink = {
      clientId: client.id,
      token: client.usageShareToken
    };
    res.redirect(`/admin/resellers/${resellerId}?success=` + encodeURIComponent('Compte client créé.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${resellerId}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/edit', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Client introuvable.'));
  try {
    clientsLib.editClient(req.params.clientId, req.body, actorFrom(req));
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` + encodeURIComponent('Client mis à jour.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/usage-link', (req, res) => {
  const client = db.prepare(
    'SELECT id, reseller_id, expiry_date FROM clients WHERE id = ? AND deleted = 0'
  ).get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Compte client introuvable.'));
  try {
    if (usageShare.isExpiredDate(client.expiry_date)) {
      throw new Error('Le compte client est déjà expiré.');
    }
    const token = usageShare.rotateForClient(client.id);
    req.session.generatedUsageLink = { clientId: client.id, token };
    audit.log(
      'admin',
      req.session.username,
      'client_usage_link_rotate',
      `Création ou renouvellement du lien de consommation du client #${client.id}`,
      client.reseller_id
    );
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` +
      encodeURIComponent('Nouveau lien de consommation créé.'));
  } catch (error) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/revoke-usage-link', (req, res) => {
  const client = db.prepare(
    'SELECT id, reseller_id FROM clients WHERE id = ? AND deleted = 0'
  ).get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Compte client introuvable.'));
  try {
    usageShare.revokeForClient(client.id);
    audit.log(
      'admin',
      req.session.username,
      'client_usage_link_revoke',
      `Révocation du lien de consommation du client #${client.id}`,
      client.reseller_id
    );
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` +
      encodeURIComponent('Lien de consommation révoqué.'));
  } catch (error) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/delete', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Client introuvable.'));
  try {
    clientsLib.deleteClient(req.params.clientId, actorFrom(req));
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` + encodeURIComponent('Client supprimé.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/reset-usage', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Client introuvable.'));
  try {
    clientsLib.resetClientUsage(req.params.clientId, actorFrom(req));
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` + encodeURIComponent('Consommation du client réinitialisée.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/resellers/:id/reset-quota', (req, res) => {
  const id = req.params.id;
  try {
    const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(id);
    if (!reseller) throw new Error('Reseller introuvable.');

    // Purely a *display* reset: clients and their live usage are left completely untouched,
    // and the historical "consommé par comptes supprimés" figure is untouched too. We just
    // capture the reseller's current raw total (live usage + everything banked so far) into
    // quota_reset_offset_gb, which getResellerStats() subtracts back out - so the displayed
    // consumed total drops to 0 right now, then grows again only from what's consumed from
    // this point forward, like zeroing an odometer trip counter.
    const statsBefore = quota.getResellerStats(reseller);
    const rawTotalGb = statsBefore.consumedTotalGb + (reseller.quota_reset_offset_gb || 0);
    db.prepare('UPDATE resellers SET quota_reset_offset_gb = ? WHERE id = ?').run(rawTotalGb, id);
    audit.log('admin', req.session.username, 'reseller_reset_quota',
      `Quota consommé total remis à zéro (affichage) pour "${reseller.username}" — clients non affectés`, id);
    res.redirect(`/admin/resellers/${id}?success=` + encodeURIComponent('Quota consommé du reseller réinitialisé.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${id}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/toggle-lock', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Client introuvable.'));
  try {
    if (client.status === 'locked_manual') clientsLib.unlockClient(req.params.clientId, actorFrom(req));
    else clientsLib.lockClient(req.params.clientId, actorFrom(req));
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` + encodeURIComponent('Statut mis à jour.'));
  } catch (e) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(e.message));
  }
});

router.post('/clients/:clientId/password', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.clientId);
  if (!client) return res.redirect('/admin?error=' + encodeURIComponent('Client introuvable.'));
  try {
    const newPass = clientsLib.changeClientPassword(req.params.clientId, req.body.new_password, actorFrom(req));
    res.redirect(`/admin/resellers/${client.reseller_id}?success=` + encodeURIComponent('Mot de passe mis à jour : ' + newPass));
  } catch (e) {
    res.redirect(`/admin/resellers/${client.reseller_id}?error=` + encodeURIComponent(e.message));
  }
});

// ---- System management: Protocol Manager / Traffic Monitor / Block Torrent ----
// Mirrors the terminal panel (menu.sh)'s equivalent menu items - admin-only, since these
// are server-wide infrastructure changes, not per-reseller/per-client account management.
// Protocol status is READ-ONLY here (see lib/protocolManager.js) - installing/uninstalling
// stays in the terminal panel, which can ask the domain/port/version questions some of
// them need.
const protocolManager = require('../lib/protocolManager');
const trafficMonitor = require('../lib/trafficMonitor');
const torrentBlock = require('../lib/torrentBlock');
const systemInfo = require('../lib/systemInfo');

router.get('/live-system', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(systemInfo.getServerMetrics());
});

router.get('/system', (req, res) => {
  const iface = trafficMonitor.getDefaultInterface();
  res.render('admin/system', {
    protocols: protocolManager.getProtocolsWithStatus(),
    iface,
    totals: iface ? trafficMonitor.getTotalsSinceBoot(iface) : { rx: null, tx: null },
    vnstatInstalled: trafficMonitor.vnstatAvailable(),
    torrentBlockEnabled: torrentBlock.isEnabled(),
    osName: systemInfo.getOsName(),
    serverIp: systemInfo.getServerIp(),
    uptime: systemInfo.getUptime(),
    error: req.query.error, success: req.query.success
  });
});

router.get('/system/traffic', async (req, res) => {
  const iface = trafficMonitor.getDefaultInterface();
  if (!iface) return res.json({ error: 'no_interface' });
  const rate = await trafficMonitor.getLiveRate(iface);
  const totals = trafficMonitor.getTotalsSinceBoot(iface);
  res.json({ iface, rate, totals });
});

router.post('/system/torrent-block', (req, res) => {
  try {
    const enabled = torrentBlock.setEnabled(req.body.enabled === '1');
    audit.log('admin', req.session.username, 'torrent_block_toggle', `Torrent blocking ${enabled ? 'enabled' : 'disabled'}`, null);
    res.redirect('/admin/system?success=' + encodeURIComponent(enabled ? 'Torrent blocking enabled.' : 'Torrent blocking disabled.'));
  } catch (e) {
    res.redirect('/admin/system?error=' + encodeURIComponent(e.message));
  }
});

module.exports = router;
