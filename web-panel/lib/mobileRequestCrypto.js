const crypto = require('crypto');

const ENVELOPE_VERSION = 1;
const MAX_CIPHERTEXT_BYTES = 16 * 1024;
const AAD_PREFIX = 'TFLOW-MOBILE-REQUEST-V1';

function decodeBase64(value, field, minBytes, maxBytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error(`Invalid encrypted mobile request field: ${field}.`);
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.toString('base64') !== value || decoded.length < minBytes || decoded.length > maxBytes) {
    throw new Error(`Invalid encrypted mobile request field: ${field}.`);
  }
  return decoded;
}

function decryptRequest(envelope, privateKeyPem, context) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)
    || envelope.version !== ENVELOPE_VERSION || typeof context !== 'string'
    || !/^[a-z]{1,16}$/.test(context)) {
    throw new Error('Invalid encrypted mobile request envelope.');
  }
  if (typeof privateKeyPem !== 'string' || !privateKeyPem.trim()) {
    throw new Error('MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY is not configured.');
  }

  const encryptedKey = decodeBase64(envelope.encryptedKey, 'encryptedKey', 256, 512);
  const iv = decodeBase64(envelope.iv, 'iv', 12, 12);
  const ciphertext = decodeBase64(envelope.ciphertext, 'ciphertext', 16, MAX_CIPHERTEXT_BYTES);
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'rsa'
    || privateKey.asymmetricKeyDetails.modulusLength < 2048
    || encryptedKey.length !== privateKey.asymmetricKeyDetails.modulusLength / 8) {
    throw new Error('Invalid mobile request decryption key.');
  }

  const aesKey = crypto.privateDecrypt({
    key: privateKey,
    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: 'sha1'
  }, encryptedKey);
  if (aesKey.length !== 32) throw new Error('Invalid mobile request encryption key.');

  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
  decipher.setAAD(Buffer.from(`${AAD_PREFIX}\n${context}`, 'utf8'));
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plaintext = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final()
  ]);
  if (plaintext.length > MAX_CIPHERTEXT_BYTES) {
    throw new Error('Decrypted mobile request is too large.');
  }
  const payload = JSON.parse(plaintext.toString('utf8'));
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid decrypted mobile request.');
  }
  return payload;
}

module.exports = { decryptRequest };
