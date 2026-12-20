const config = require('../config');
const mobileAccount = require('./mobileAccount');
const mobileCrypto = require('./mobileCrypto');
const mobileIdentity = require('./mobileIdentity');
const mobileRequestCrypto = require('./mobileRequestCrypto');
const xuiAccounts = require('./xuiAccounts');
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
    let client;
    try {
      client = mobileAccount.findLinkedClient(installationId);
    } catch (error) {
      console.error(
        'Échec de résolution du compte mobile temps réel :',
        error instanceof Error ? error.message : String(error)
      );
      stop();
      closeWithError(socket, 1011, 'Unable to resolve mobile account');
      return;
    }
    if (!client) {
      stop();
      closeWithError(socket, 1008, 'Mobile account not linked');
      return;
    }
    if (!config.MOBILE_RESPONSE_SIGNING_PRIVATE_KEY
      || !config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY || !client.mobile_public_key) {
      closeWithError(socket, 1011, 'Mobile service unavailable');
      stop();
      return;
    }
    try {
      if (client.type === 'xui') {
        await xuiAccounts.refreshUsage({ panelId: client.panel_id || 'default' });
        client = mobileAccount.findLinkedClient(installationId);
        if (!client) {
          stop();
          closeWithError(socket, 1008, 'Mobile account not linked');
          return;
        }
      }
      if (!client.mobile_public_key) {
        stop();
        closeWithError(socket, 1011, 'Mobile service unavailable');
        return;
      }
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
      request = mobileRequestCrypto.decryptRequest(
        JSON.parse(message.toString('utf8')),
        config.MOBILE_REQUEST_DECRYPTION_PRIVATE_KEY,
        'live'
      );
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
    let client;
    try {
      client = mobileAccount.findLinkedClient(installationId);
    } catch (error) {
      console.error(
        'Échec de résolution du compte mobile temps réel :',
        error instanceof Error ? error.message : String(error)
      );
      closeWithError(socket, 1011, 'Unable to resolve mobile account');
      return;
    }
    if (!client || !client.mobile_public_key) {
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
