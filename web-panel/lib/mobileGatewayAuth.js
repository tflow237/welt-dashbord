const crypto = require('crypto');
const config = require('../config');

function isWorkerAuthorized(authorizationHeader) {
  const expectedSecret = config.MOBILE_WORKER_SECRET;
  if (!expectedSecret || Buffer.byteLength(expectedSecret) < 32) return false;
  if (typeof authorizationHeader !== 'string') return false;

  const expected = Buffer.from(`Bearer ${expectedSecret}`, 'utf8');
  const provided = Buffer.from(authorizationHeader, 'utf8');
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

module.exports = { isWorkerAuthorized };
