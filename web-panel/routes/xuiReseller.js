const express = require('express');
const QRCode = require('qrcode');
const db = require('../db/database');
const quota = require('../lib/quota');
const xuiAccounts = require('../lib/xuiAccounts');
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
  const accessAllowed = hasXuiAccess(reseller);
  const accounts = xuiAccounts.listAccounts(reseller.id);
  let inbounds = [];
  let vlessInbounds = [];
  let connectionError = (accessAllowed || accounts.length > 0)
    ? xuiAccounts.getConfigurationError()
    : null;
  let syncWarning = null;
  let onlineXuiEmails = new Set();
  if ((accessAllowed || accounts.length > 0) && !connectionError) {
    if (accessAllowed) {
      try {
        inbounds = await xuiAccounts.listEnabledInbounds();
        const allowedIds = new Set(xuiAccounts.getAllowedInboundIds(reseller));
        vlessInbounds = inbounds.filter((inbound) =>
          String(inbound.protocol || '').toLowerCase() === 'vless' &&
          allowedIds.has(Number(inbound.id))
        );
      } catch (error) {
        connectionError = error.message;
      }
    }
    try {
      await xuiAccounts.refreshUsage();
      if (accounts.length > 0) {
        onlineXuiEmails = await xuiAccounts.getOnlineEmails();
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

  res.set('Cache-Control', 'no-store');
  res.render('reseller/xui', {
    reseller,
    accessAllowed,
    mobileEngines: xuiAccounts.getAllowedMobileProfiles(reseller)
      .filter((profile) => profile === 'xray' || profile === 'v2ray'),
    accounts: accountRows,
    stats: quota.getResellerStats(reseller, onlineXuiEmails),
    onlineXuiClientCount,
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
    await xuiAccounts.createClient(req.xuiReseller.id, req.body, {
      type: 'reseller',
      name: req.session.username
    });
    res.redirect('/reseller/xui?success=' + encodeURIComponent('Compte XUI créé.'));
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
    res.set('Cache-Control', 'no-store');
    res.render('reseller/xui_links', {
      email: result.email,
      links,
      error: null
    });
  } catch (error) {
    res.set('Cache-Control', 'no-store');
    res.status(502).render('reseller/xui_links', {
      email: '',
      links: [],
      error: error.message
    });
  }
});

module.exports = router;
