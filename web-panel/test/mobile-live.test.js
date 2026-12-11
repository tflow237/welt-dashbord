const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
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
const mobileCrypto = require('../lib/mobileCrypto');
const { attachLiveClient } = require('../lib/mobileLive');

test('live quota socket closes when the computed account status is inactive', () => {
  const originalSecret = config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY;
  const originalFindLinkedClient = mobileAccount.findLinkedClient;
  const originalGetSnapshot = mobileAccount.getSnapshot;
  const originalEncryptForDevice = mobileCrypto.encryptForDevice;
  const closeCalls = [];
  config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY = 'test-key';
  mobileAccount.findLinkedClient = () => ({ type: 'ssh', mobile_public_key: 'test-public-key' });
  mobileAccount.getSnapshot = () => ({ status: 'locked_expired' });
  mobileCrypto.encryptForDevice = (payload) => payload;

  const socket = new EventEmitter();
  socket.readyState = WebSocket.OPEN;
  socket.send = () => {};
  socket.close = (code, reason) => {
    closeCalls.push({ code, reason });
    socket.readyState = WebSocket.CLOSING;
  };

  try {
    attachLiveClient(socket);
    socket.emit('message', Buffer.from(JSON.stringify({ installationId: 'A'.repeat(43) })));
    assert.equal(closeCalls.length, 1);
    assert.equal(closeCalls[0].code, 1008);
  } finally {
    config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY = originalSecret;
    mobileAccount.findLinkedClient = originalFindLinkedClient;
    mobileAccount.getSnapshot = originalGetSnapshot;
    mobileCrypto.encryptForDevice = originalEncryptForDevice;
    delete require.cache[require.resolve('../lib/mobileLive')];
    delete require.cache[mobileAccountPath];
  }
});
