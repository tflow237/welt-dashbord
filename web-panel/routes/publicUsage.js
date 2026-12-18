const express = require('express');
const rateLimit = require('express-rate-limit');
const i18n = require('../lib/i18n');
const usageShare = require('../lib/usageShare');

const router = express.Router();

function getLanguage(req) {
  if (req.session && req.session.lang === 'en') return 'en';
  if (req.session && req.session.lang === 'fr') return 'fr';
  return req.acceptsLanguages('en') === 'en' ? 'en' : 'fr';
}

function setPrivateHeaders(res) {
  res.set({
    'Cache-Control': 'no-store, private',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow'
  });
}

const usageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    setPrivateHeaders(res);
    res.status(429).json({
      error: i18n.t('public_usage.load_error', getLanguage(req))
    });
  }
});

router.get('/c', (req, res) => {
  const lang = getLanguage(req);
  setPrivateHeaders(res);
  res.render('public_usage', {
    lang,
    t: (key) => i18n.t(key, lang),
    title: i18n.t('public_usage.title', lang)
  });
});

router.post('/api/public-usage', usageLimiter, (req, res) => {
  const lang = getLanguage(req);
  setPrivateHeaders(res);
  try {
    const snapshot = usageShare.findPublicSnapshot(req.body && req.body.token);
    if (!snapshot) {
      return res.status(404).json({
        error: i18n.t('public_usage.invalid', lang)
      });
    }
    return res.json(snapshot);
  } catch (error) {
    console.error(
      'Échec de lecture du lien public de consommation :',
      error instanceof Error ? error.message : String(error)
    );
    return res.status(503).json({
      error: i18n.t('public_usage.load_error', lang)
    });
  }
});

module.exports = router;
