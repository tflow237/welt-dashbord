const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const { decryptRequest } = require('../lib/mobileRequestCrypto');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

function encryptRequest(payload, context) {
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  cipher.setAAD(Buffer.from(`TFLOW-MOBILE-REQUEST-V1\n${context}`, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')),
    cipher.final(),
    cipher.getAuthTag()
  ]);
  return {
    version: 1,
    encryptedKey: crypto.publicEncrypt({
      key: publicKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha1'
    }, aesKey).toString('base64'),
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };
}

test('mobile request envelope decrypts only for its intended endpoint', () => {
  const payload = { installationId: 'A'.repeat(43), devicePublicKey: 'device-key' };
  const envelope = encryptRequest(payload, 'profile');
  assert.deepEqual(decryptRequest(envelope, privateKey, 'profile'), payload);
  assert.throws(() => decryptRequest(envelope, privateKey, 'live'));
});

test('FREE DATA request uses a separate encryption context from account profile sync', () => {
  const payload = { installationId: 'F'.repeat(43), devicePublicKey: 'device-key' };
  const envelope = encryptRequest(payload, 'freedata');

  assert.deepEqual(decryptRequest(envelope, privateKey, 'freedata'), payload);
  assert.throws(() => decryptRequest(envelope, privateKey, 'profile'));
});

test('mobile request envelope rejects invalid versions, keys, and tampering', () => {
  const envelope = encryptRequest({ installationId: 'A'.repeat(43) }, 'live');
  assert.throws(() => decryptRequest({ ...envelope, version: 2 }, privateKey, 'live'));
  assert.throws(() => decryptRequest(envelope, '', 'live'));
  assert.throws(() => decryptRequest({
    ...envelope,
    ciphertext: Buffer.alloc(32, 9).toString('base64')
  }, privateKey, 'live'));
});
