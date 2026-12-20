const assert = require('node:assert/strict');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const clientsPath = require.resolve('../lib/clients');
const originalDb = require.cache[dbPath];
const originalClients = require.cache[clientsPath];
const xuiClient = {
  id: 8,
  email: 'client@example.test',
  reseller_name: 'reseller',
  mobile_id_hash: null,
  status: 'active',
  quota_gb: 10,
  usage_gb: 2,
  expiry_date: null
};

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    prepare: (sql) => ({
      get: () => sql.includes('FROM xui_clients') ? xuiClient : null
    })
  }
};
require.cache[clientsPath] = {
  id: clientsPath,
  filename: clientsPath,
  loaded: true,
  exports: { clientUsageGb: () => 0 }
};

const mobileAccount = require('../lib/mobileAccount');

test('mobile app can resolve a linked XUI client and reports its XUI quota', () => {
  const client = mobileAccount.findLinkedClient('A'.repeat(43));
  assert.equal(client.type, 'xui');
  assert.equal(client.email, 'client@example.test');

  const snapshot = mobileAccount.getSnapshot(client);
  assert.equal(snapshot.username, 'client@example.test');
  assert.equal(snapshot.usedGb, 2);
  assert.equal(snapshot.usedBytes, 2 * 1024 ** 3);
  assert.equal(snapshot.quotaGb, 10);
  assert.equal(snapshot.quotaBytes, 10 * 1024 ** 3);
  assert.equal(snapshot.remainingGb, 8);
  assert.equal(snapshot.remainingBytes, 8 * 1024 ** 3);
});

test.after(() => {
  delete require.cache[require.resolve('../lib/mobileAccount')];
  delete require.cache[dbPath];
  delete require.cache[clientsPath];
  if (originalDb) require.cache[dbPath] = originalDb;
  if (originalClients) require.cache[clientsPath] = originalClients;
});
