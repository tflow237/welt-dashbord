const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const test = require('node:test');
const { WebSocket } = require('ws');

const config = require('../config');
const mobileAccountPath = require.resolve('../lib/mobileAccount');
const mobileAccount = {
  findLinkedClient: () => null,
  getSnapshot: () => ({ status: 'active' })
};
require.cache[mobileAccountPath] = {
  id: mobileAccountPath,
  filename: mobileAccountPath,
  loaded: true,
  exports: mobileAccount
};
const xuiAccountsPath = require.resolve('../lib/xuiAccounts');
const originalXuiAccounts = require.cache[xuiAccountsPath];
const refreshUsageCalls = [];
require.cache[xuiAccountsPath] = {
  id: xuiAccountsPath,
  filename: xuiAccountsPath,
  loaded: true,
  exports: {
    refreshUsage: async (options) => refreshUsageCalls.push(options)
  }
};
const mobileCrypto = require('../lib/mobileCrypto');
const { attachLiveClient } = require('../lib/mobileLive');

const requestKeys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});

function encryptLiveAuthentication(payload) {
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  cipher.setAAD(Buffer.from('TFLOW-MOBILE-REQUEST-V1\nlive', 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')),
    cipher.final(),
    cipher.getAuthTag()
  ]);
  return JSON.stringify({
    version: 1,
    encryptedKey: crypto.publicEncrypt({
      key: requestKeys.publicKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha1'
    }, aesKey).toString('base64'),
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  });
}

test('live quota socket refreshes XUI usage before sending and closes for inactive accounts', async () => {
  const originalSecret = config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY;
  const originalRequestKey = config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY;
  const originalFindLinkedClient = mobileAccount.findLinkedClient;
  const originalGetSnapshot = mobileAccount.getSnapshot;
  const originalEncryptForDevice = mobileCrypto.encryptForDevice;
  const originalRefreshUsage = require.cache[xuiAccountsPath].exports.refreshUsage;
  const closeCalls = [];
  config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY = 'test-key';
  config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY = requestKeys.privateKey;
  mobileAccount.getSnapshot = () => ({ status: 'locked_expired' });
  mobileCrypto.encryptForDevice = (payload) => payload;

  try {
    for (const type of ['ssh', 'xui']) {
      mobileAccount.findLinkedClient = () => ({ type, mobile_public_key: 'test-public-key' });
      const socket = new EventEmitter();
      socket.readyState = WebSocket.OPEN;
      socket.send = () => {};
      socket.close = (code, reason) => {
        closeCalls.push({ code, reason });
        socket.readyState = WebSocket.CLOSING;
      };

      attachLiveClient(socket);
      socket.emit('message', Buffer.from(encryptLiveAuthentication({ installationId: 'A'.repeat(43) })));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(closeCalls.length, type === 'ssh' ? 1 : 2);
      assert.equal(closeCalls[closeCalls.length - 1].code, 1008);
    }
    assert.deepEqual(refreshUsageCalls, [{ panelId: 'default' }]);
  } finally {
    config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY = originalSecret;
    config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY = originalRequestKey;
    mobileAccount.findLinkedClient = originalFindLinkedClient;
    mobileAccount.getSnapshot = originalGetSnapshot;
    mobileCrypto.encryptForDevice = originalEncryptForDevice;
    require.cache[xuiAccountsPath].exports.refreshUsage = originalRefreshUsage;
    delete require.cache[require.resolve('../lib/mobileLive')];
    delete require.cache[xuiAccountsPath];
    if (originalXuiAccounts) require.cache[xuiAccountsPath] = originalXuiAccounts;
    delete require.cache[mobileAccountPath];
  }
});
