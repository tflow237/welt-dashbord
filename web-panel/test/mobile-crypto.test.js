const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const mobileCrypto = require('../lib/mobileCrypto');

test('mobile envelope is encrypted for its device and signed by the VPS key', () => {
  const deviceKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const devicePublicKey = deviceKeys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const signingPrivateKey = signingKeys.privateKey.export({ format: 'pem', type: 'pkcs8' });
  const signingPublicKey = signingKeys.publicKey;
  const payload = { quotaGb: 5, usedGb: 1.25, profile: { username: 'test-user' } };

  const envelope = mobileCrypto.encryptForDevice(payload, devicePublicKey, signingPrivateKey);

  assert.equal(envelope.version, 1);
  assert.equal(envelope.keyId, mobileCrypto.getPublicKeyId(signingPublicKey));
  assert.equal(envelope.recipientKeyId, mobileCrypto.getPublicKeyId(deviceKeys.publicKey));
  assert.equal(crypto.verify(
    'sha256',
    mobileCrypto.serializeSignedFields(envelope),
    signingPublicKey,
    Buffer.from(envelope.signature, 'base64')
  ), true);

  const aesKey = crypto.privateDecrypt({
    key: deviceKeys.privateKey,
    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: 'sha1'
  }, Buffer.from(envelope.encryptedKey, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(envelope.iv, 'base64'));
  decipher.setAAD(Buffer.from(
    `TFLOW-MOBILE-ENVELOPE\n${envelope.version}\n${envelope.keyId}\n${envelope.recipientKeyId}\n${envelope.issuedAt}`,
    'utf8'
  ));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final()
  ]);
  assert.deepEqual(JSON.parse(plaintext.toString('utf8')), payload);
});

test('mobile envelope rejects undersized device keys and non-ECDSA signing keys', () => {
  const weakDevice = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  const signing = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  assert.throws(() => mobileCrypto.encryptForDevice(
    { status: 'active' },
    weakDevice.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    signing.privateKey.export({ format: 'pem', type: 'pkcs8' })
  ), /at least 2048 bits/);

  const device = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const invalidSigningKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => mobileCrypto.encryptForDevice(
    { status: 'active' },
    device.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    invalidSigningKey.privateKey.export({ format: 'pem', type: 'pkcs8' })
  ), /ECDSA P-256/);
});
