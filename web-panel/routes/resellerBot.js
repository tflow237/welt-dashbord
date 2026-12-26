const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');
const bots = require('../lib/resellerBots');
const { requireReseller } = require('../middleware/auth');

const router = express.Router();

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

router.get('/bot', requireReseller, (req, res) => {
  res.render('reseller/bot', { settings: bots.settings(req.session.userId), error: req.query.error, success: req.query.success });
});

router.post('/bot', requireReseller, async (req, res) => {
  const resellerId = req.session.userId;
  const enabled = req.body.enabled === '1' ? 1 : 0;
  const apiEnabled = req.body.api_enabled === '1' ? 1 : 0;
  const chats = String(req.body.admin_chat_ids || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (chats.some((chat) => !/^[-]?\d+$/.test(chat))) {
    return res.redirect('/reseller/bot?error=' + encodeURIComponent('Les Chat IDs doivent être numériques.'));
  }
  let apiServer;
  try {
    apiServer = await bots.validateApiServer(req.body.telegram_api_server);
  } catch (error) {
    return res.redirect('/reseller/bot?error=' + encodeURIComponent(error.message));
  }
  const current = bots.settings(resellerId);
  const token = String(req.body.bot_token || '').trim() || current.bot_token;
  if (enabled && (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token))) {
    return res.redirect('/reseller/bot?error=' + encodeURIComponent('Un token Telegram valide est requis pour activer le bot.'));
  }
  db.prepare(`
    UPDATE reseller_bot_settings
    SET enabled = ?, bot_token = ?, admin_chat_ids = ?, telegram_api_server = ?, language = ?,
        api_enabled = ?, api_key = ?, updated_at = datetime('now')
    WHERE reseller_id = ?
  `).run(enabled, token, chats.join(','),
    apiServer, req.body.language === 'en' ? 'en' : 'fr',
    apiEnabled, String(req.body.api_key || '').trim(), resellerId);
  bots.stop(resellerId);
  res.redirect('/reseller/bot?success=' + encodeURIComponent('Configuration du bot enregistrée.'));
});

router.post('/bot/generate-api-key', requireReseller, (req, res) => {
  const key = bots.generateApiKey();
  db.prepare('UPDATE reseller_bot_settings SET api_key = ?, updated_at = datetime(\'now\') WHERE reseller_id = ?')
    .run(key, req.session.userId);
  res.redirect('/reseller/bot?success=' + encodeURIComponent('Nouvelle clé API générée.'));
});

const apiRouter = express.Router();
apiRouter.get('/reseller-bot/accounts', (req, res) => {
  const supplied = req.get('X-API-Key') || (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!supplied) return res.status(401).json({ error: 'API key required.' });
  const rows = db.prepare('SELECT reseller_id, api_key FROM reseller_bot_settings WHERE api_enabled = 1').all();
  const match = rows.find((row) => safeEqual(supplied, row.api_key));
  if (!match) return res.status(401).json({ error: 'Invalid API key.' });
  const data = bots.listAccounts(match.reseller_id);
  if (!data) return res.status(404).json({ error: 'Reseller not found.' });
  res.set('Cache-Control', 'no-store');
  res.json(data);
});

module.exports = { router, apiRouter };
