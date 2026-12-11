const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const mobileProfileStore = require('../lib/mobileProfileStore');
const storageKey = crypto.randomBytes(32).toString('base64');
const profile = {
  appVersion: 22,
  ConfigValidityDate: 0,
  ConnectionMode: 'MODO_HTTP',
  isHTTPDirect: false,
  isPayloadAfterTLS: false,
  isLockConfig: true,
  isLockAppSettings: true,
  isEnableUdp: false,
  UDPAddr: '',
  isEnableDNS: false,
  DNS1: '',
  DNS2: '',
  ConfigMsg: '',
  onlyMobileData: false,
  TLSVersion: 'auto',
  CurrentPayload: 'GET / HTTP/1.1[crlf][crlf]',
  ServerSSH: 'vpn.example.test:80',
  ServerProxy: '',
  ServerSNI: '',
  LockEditLogin: true,
  ConfigAuthData: ''
};

test('mobile profile template is encrypted at rest and decrypts with its key', () => {
  const encrypted = mobileProfileStore.encryptTemplate(profile, storageKey);
  assert.equal(encrypted.includes('vpn.example.test'), false);
  assert.deepEqual(mobileProfileStore.decryptTemplate(encrypted, storageKey), profile);
});

test('mobile profile tampering and missing storage keys fail explicitly', () => {
  const encrypted = JSON.parse(mobileProfileStore.encryptTemplate(profile, storageKey));
  encrypted.ciphertext = Buffer.alloc(20, 1).toString('base64');
  assert.throws(() => mobileProfileStore.decryptTemplate(JSON.stringify(encrypted), storageKey));
  assert.throws(() => mobileProfileStore.encryptTemplate(profile, ''), /not configured/);
});
