const test = require('node:test');
const assert = require('node:assert/strict');
const { validateRequestOrigin } = require('../lib/requestOrigin');

function request({ host = 'panel.example.com:2045', origin, forwarded = 'https', protocol = 'http' } = {}) {
  return {
    method: 'POST',
    protocol,
    get(name) {
      if (name === 'host') return host;
      if (name === 'Origin') return origin;
      if (name === 'Referer') return undefined;
      if (name === 'X-Forwarded-Proto') return forwarded;
      return undefined;
    }
  };
}

test('accepts a matching HTTPS Nginx origin', () => {
  assert.equal(validateRequestOrigin(
    request({ origin: 'https://panel.example.com:2045/login' }),
    { DOMAIN: 'panel.example.com', BEHIND_TLS_PROXY: true, TLS_MODE: 'nginx' }
  ), true);
});

test('accepts HTTPS origin when an external TLS terminator forwards HTTP internally', () => {
  assert.equal(validateRequestOrigin(
    request({ origin: 'https://panel.example.com:2045/login', forwarded: 'http', protocol: 'http' }),
    { DOMAIN: 'panel.example.com', BEHIND_TLS_PROXY: true, TLS_MODE: 'nginx' }
  ), true);
});

test('rejects a cross-domain origin', () => {
  assert.equal(validateRequestOrigin(
    request({ origin: 'https://evil.example/login' }),
    { DOMAIN: 'panel.example.com', BEHIND_TLS_PROXY: true, TLS_MODE: 'nginx' }
  ), false);
});
