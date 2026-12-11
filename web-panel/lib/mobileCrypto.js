const crypto = require('crypto');

const ENVELOPE_VERSION = 1;
const OAEP_HASH = 'sha1';

function getPublicKeyId(publicKey) {
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 24);
}

function serializeSignedFields(envelope) {
  return Buffer.from([
    'TFLOW-MOBILE-ENVELOPE',
    String(envelope.version),
    envelope.keyId,
    envelope.recipientKeyId,
    String(envelope.issuedAt),
    envelope.encryptedKey,
    envelope.iv,
    envelope.tag,
    envelope.ciphertext
  ].join('\n'), 'utf8');
}

function encryptForDevice(payload, devicePublicKeyDerBase64, signingPrivateKeyPem) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Mobile response payload must be an object.');
  }
  if (typeof devicePublicKeyDerBase64 !== 'string' || typeof signingPrivateKeyPem !== 'string') {
    throw new Error('Mobile encryption keys are required.');
  }

  const devicePublicKey = crypto.createPublicKey({
    key: Buffer.from(devicePublicKeyDerBase64, 'base64'),
    format: 'der',
    type: 'spki'
  });
  if (devicePublicKey.asymmetricKeyType !== 'rsa' || devicePublicKey.asymmetricKeyDetails.modulusLength < 2048) {
    throw new Error('Mobile device key must be RSA with at least 2048 bits.');
  }

  const signingPrivateKey = crypto.createPrivateKey(signingPrivateKeyPem);
  if (signingPrivateKey.asymmetricKeyType !== 'ec' ||
      signingPrivateKey.asymmetricKeyDetails.namedCurve !== 'prime256v1') {
    throw new Error('Mobile response signing key must be ECDSA P-256.');
  }

  const signingPublicKey = crypto.createPublicKey(signingPrivateKey);
  const keyId = getPublicKeyId(signingPublicKey);
  const recipientKeyId = getPublicKeyId(devicePublicKey);
  const issuedAt = Date.now();
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`TFLOW-MOBILE-ENVELOPE\n${ENVELOPE_VERSION}\n${keyId}\n${recipientKeyId}\n${issuedAt}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  const envelope = {
    version: ENVELOPE_VERSION,
    keyId,
    recipientKeyId,
    issuedAt,
    encryptedKey: crypto.publicEncrypt({
      key: devicePublicKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: OAEP_HASH
    }, aesKey).toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };
  envelope.signature = crypto.sign('sha256', serializeSignedFields(envelope), signingPrivateKey).toString('base64');
  return envelope;
}

module.exports = {
  encryptForDevice,
  getPublicKeyId,
  serializeSignedFields
};
