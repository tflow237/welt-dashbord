const config = require('../config');
const mobileAccount = require('./mobileAccount');
const mobileCrypto = require('./mobileCrypto');
const mobileIdentity = require('./mobileIdentity');
const { WebSocket } = require('ws');

const AUTH_TIMEOUT_MS = 10000;
const UPDATE_INTERVAL_MS = 10000;

function closeWithError(socket, code, message) {
  if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
    socket.close(code, message);
  }
}

function attachLiveClient(socket) {
  let installationId = null;
  let intervalId = null;
  const authTimeout = setTimeout(() => closeWithError(socket, 1008, 'Authentication required'), AUTH_TIMEOUT_MS);

  function stop() {
    clearTimeout(authTimeout);
    if (intervalId) clearInterval(intervalId);
  }

  async function sendSnapshot() {
    if (!installationId || socket.readyState !== WebSocket.OPEN) return;
    const client = mobileAccount.findLinkedClient(installationId);
    if (!client || client.type !== 'ssh') {
      stop();
      closeWithError(socket, 1008, 'Mobile account not linked');
      return;
    }
    if (!config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY || !client.mobile_public_key) {
      closeWithError(socket, 1011, 'Mobile service unavailable');
      stop();
      return;
    }
    try {
      const account = mobileAccount.getSnapshot(client);
      const envelope = mobileCrypto.encryptForDevice(
        { type: 'quota', account },
        client.mobile_public_key,
        config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY
      );
      socket.send(JSON.stringify(envelope));
      if (account.status !== 'active') {
        stop();
        socket.close(1008, 'Account inactive');
      }
    } catch (error) {
      console.error(
        'Échec envoi quota mobile temps réel :',
        error instanceof Error ? error.message : String(error)
      );
      stop();
      closeWithError(socket, 1011, 'Unable to send mobile usage');
    }
  }

  socket.once('message', (message) => {
    clearTimeout(authTimeout);
    let request;
    try {
      request = JSON.parse(message.toString('utf8'));
    } catch {
      closeWithError(socket, 1008, 'Invalid authentication message');
      return;
    }
    try {
      installationId = mobileIdentity.normalizeInstallationId(request.installationId);
    } catch {
      closeWithError(socket, 1008, 'Invalid installation ID');
      return;
    }
    const client = mobileAccount.findLinkedClient(installationId);
    if (!client || client.type !== 'ssh' || !client.mobile_public_key) {
      closeWithError(socket, 1008, 'Mobile account not linked');
      return;
    }
    intervalId = setInterval(sendSnapshot, UPDATE_INTERVAL_MS);
    sendSnapshot();
  });

  socket.on('close', stop);
  socket.on('error', stop);
}

module.exports = { attachLiveClient };
