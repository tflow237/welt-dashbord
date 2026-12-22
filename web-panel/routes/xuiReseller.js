const express = require('express');
const QRCode = require('qrcode');
const db = require('../db/database');
const quota = require('../lib/quota');
const usageShare = require('../lib/usageShare');
const audit = require('../lib/audit');
const xuiAccounts = require('../lib/xuiAccounts');
const mobileProfileStore = require('../lib/mobileProfileStore');
const { requireReseller } = require('../middleware/auth');

const router = express.Router();
router.use(requireReseller);
router.use((req, res, next) => {
  req.xuiReseller = loadReseller(req);
  if (!req.xuiReseller) return res.redirect('/login');
  next();
});

function loadReseller(req) {
  return db.prepare('SELECT * FROM resellers WHERE id = ?').get(req.session.userId);
}

function hasXuiAccess(reseller) {
  return JSON.parse(reseller.protocols || '[]').includes('xui');
}

function requireXuiAccess(req, res, next) {
  if (!hasXuiAccess(req.xuiReseller)) {
    return res.redirect('/reseller?error=' + encodeURIComponent('La gestion des comptes XUI n’est pas activée pour ton compte.'));
  }
  next();
}

router.get('/', async (req, res) => {
  const reseller = req.xuiReseller;
  const panelId = xuiAccounts.getPanelId(reseller);
  const accessAllowed = hasXuiAccess(reseller);
  const allowedMobileEngines = xuiAccounts.getAllowedMobileProfiles(reseller)
    .filter((profile) => profile === 'xray' || profile === 'v2ray');
  let panelMobileProfileSlots = [];
  try {
    panelMobileProfileSlots = xuiAccounts.getPanelMobileProfileSlots(panelId);
  } catch (error) {
    panelMobileProfileSlots = [];
  }
  const mobileEngines = panelMobileProfileSlots
    .filter((slot) => mobileProfileStore.isConfigured(slot))
    .map((slot) => mobileProfileStore.engineForSlot(slot))
    .filter((engine, index, engines) => allowedMobileEngines.includes(engine)
      && engines.indexOf(engine) === index);
  const accounts = xuiAccounts.listAccounts(reseller.id);
  let inbounds = [];
  let vlessInbounds = [];
  let connectionError = null;
  if (accessAllowed || accounts.length > 0) {
    try {
      connectionError = xuiAccounts.getConfigurationError(panelId);
    } catch (error) {
      connectionError = error.message;
    }
  }
  if (connectionError && !xuiAccounts.listPanels().some((panel) => panel.id === panelId)) {
    connectionError = `Le panel 3X-UI "${panelId}" n’est plus déclaré. L’administrateur doit reconfigurer ce panel.`;
  }
  let syncWarning = null;
  let onlineXuiEmails = new Set();
  if ((accessAllowed || accounts.length > 0) && !connectionError) {
    if (accessAllowed) {
      try {
        inbounds = await xuiAccounts.listEnabledInbounds(panelId);
        const allowedIds = new Set(xuiAccounts.getAllowedInboundIds(reseller));
        vlessInbounds = inbounds.filter((inbound) =>
          String(inbound.protocol || '').toLowerCase() === 'vless' &&
          allowedIds.has(Number(inbound.id))
        ).map((inbound) => {
          return {
            ...inbound,
            mobileProfileSlots: panelMobileProfileSlots,
            mobileEngines
          };
        });
      } catch (error) {
        connectionError = error.message;
      }
    }
    try {
      await xuiAccounts.refreshUsage({ panelId });
      if (accounts.length > 0) {
        onlineXuiEmails = await xuiAccounts.getOnlineEmails(panelId);
      }
    } catch (error) {
      syncWarning = error.message;
    }
  }
  const inboundNames = new Map(inbounds.map((inbound) => [
    Number(inbound.id),
    `${inbound.remark || inbound.protocol} :${inbound.port}`
  ]));
  const accountRows = accounts.map((account) => ({
    ...account,
    onlineCount: onlineXuiEmails.has(account.email.toLowerCase()) ? 1 : 0,
    inboundLabels: account.inboundIds.map((id) => inboundNames.get(Number(id)) || `#${id}`)
  }));
  const onlineXuiClientCount = accountRows.filter((account) => account.onlineCount > 0).length;
  const generatedUsageLink = req.session.generatedUsageLink
    && String(req.session.generatedUsageLink.clientId).startsWith('xui-')
    ? req.session.generatedUsageLink
    : null;
  if (generatedUsageLink) delete req.session.generatedUsageLink;

  res.set('Cache-Control', 'no-store');
  res.render('reseller/xui', {
    reseller,
    accessAllowed,
    mobileEngines,
    panelMobileProfileSlots,
    accounts: accountRows,
    stats: quota.getResellerStats(reseller, onlineXuiEmails),
    onlineXuiClientCount,
    panelName: xuiAccounts.listPanels().find((panel) => panel.id === panelId)?.name || panelId,
    generatedUsageLink,
    inbounds,
    vlessInbounds,
    connectionError,
    syncWarning,
    error: req.query.error,
    success: req.query.success
  });
});

router.post('/clients', requireXuiAccess, async (req, res) => {
  try {
    const account = await xuiAccounts.createClient(req.xuiReseller.id, req.body, {
      type: 'reseller',
      name: req.session.username
    });
    req.session.generatedUsageLink = {
      clientId: `xui-${account.id}`,
      token: account.usageShareToken
    };
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Compte VLESS créé; lien de consommation prêt à copier.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.get('/clients/:clientId/vless-id', async (req, res) => {
  const account = db.prepare(
    'SELECT id, email, panel_id FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(req.params.clientId, req.xuiReseller.id);
  if (!account) return res.status(404).json({ error: 'Compte VLESS introuvable.' });
  try {
    const uuid = await xuiAccounts.getClientUuid(account.email, account.panel_id || 'default');
    res.set('Cache-Control', 'no-store').json({ uuid });
  } catch (error) {
    res.status(error.status || 502).json({ error: error.message });
  }
});

router.post('/clients/:clientId/usage-link', async (req, res) => {
  const reseller = req.xuiReseller;
  const account = db.prepare(
    'SELECT id, expiry_date FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(req.params.clientId, reseller.id);
  if (!account) return res.redirect('/reseller/xui?error=' + encodeURIComponent('Compte VLESS introuvable.'));
  try {
    if (usageShare.isExpiredDate(account.expiry_date)) {
      throw new Error('Le compte VLESS est déjà expiré.');
    }
    const token = usageShare.rotateForXuiClient(account.id);
    req.session.generatedUsageLink = { clientId: `xui-${account.id}`, token };
    audit.log(
      'reseller',
      req.session.username,
      'xui_usage_link_rotate',
      `Création ou renouvellement du lien de consommation du compte VLESS #${account.id}`,
      reseller.id
    );
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Nouveau lien de consommation créé.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/copy-usage-link', (req, res) => {
  const reseller = req.xuiReseller;
  const account = db.prepare(
    'SELECT id FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(req.params.clientId, reseller.id);
  if (!account) return res.redirect('/reseller/xui?error=' + encodeURIComponent('Compte VLESS introuvable.'));
  try {
    const token = usageShare.getTokenForXuiClient(account.id);
    if (!token) throw new Error('Aucun lien de consommation actif. Crée un lien avant de le copier.');
    req.session.generatedUsageLink = { clientId: `xui-${account.id}`, token };
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Lien de consommation prêt à être copié.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/revoke-usage-link', (req, res) => {
  const reseller = req.xuiReseller;
  const account = db.prepare(
    'SELECT id FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0'
  ).get(req.params.clientId, reseller.id);
  if (!account) return res.redirect('/reseller/xui?error=' + encodeURIComponent('Compte VLESS introuvable.'));
  try {
    usageShare.revokeForXuiClient(account.id);
    audit.log(
      'reseller',
      req.session.username,
      'xui_usage_link_revoke',
      `Révocation du lien de consommation du compte VLESS #${account.id}`,
      reseller.id
    );
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Lien de consommation révoqué.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/edit', async (req, res) => {
  try {
    await xuiAccounts.editClient(req.params.clientId, req.xuiReseller.id, req.body, {
      type: 'reseller',
      name: req.session.username
    });
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Compte XUI mis à jour.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/toggle', async (req, res) => {
  try {
    if (!['true', 'false'].includes(req.body.enabled)) throw new Error('Action de compte invalide.');
    await xuiAccounts.setClientEnabled(
      req.params.clientId,
      req.xuiReseller.id,
      req.body.enabled === 'true',
      { type: 'reseller', name: req.session.username }
    );
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Statut du compte XUI mis à jour.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.post('/clients/:clientId/delete', async (req, res) => {
  try {
    await xuiAccounts.deleteClient(req.params.clientId, req.xuiReseller.id, {
      type: 'reseller',
      name: req.session.username
    });
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Compte XUI supprimé.'));
  } catch (error) {
    res.redirect('/reseller/xui?error=' + encodeURIComponent(error.message));
  }
});

router.get('/clients/:clientId/links', async (req, res) => {
  try {
    const result = await xuiAccounts.getClientLinks(req.params.clientId, req.xuiReseller.id);
    const links = await Promise.all(result.links.map(async (url) => ({
      url,
      qrDataUrl: await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 180 })
    })));
    let mobileProfile = null;
    let mobileProfileError = null;
    try {
      mobileProfile = await xuiAccounts.getClientMobileProfile(req.params.clientId, req.xuiReseller.id);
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
      role: 'reseller',
      backUrl: '/reseller/xui',
      email: result.email,
      links,
      mobileProfile,
      mobileProfileError,
      error: null
    });
  } catch (error) {
    res.set('Cache-Control', 'no-store');
    res.status(502).render('reseller/xui_links', {
      role: 'reseller',
      backUrl: '/reseller/xui',
      email: '',
      links: [],
      mobileProfile: null,
      mobileProfileError: null,
      error: error.message
    });
  }
});

module.exports = router;
