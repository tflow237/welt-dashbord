const assert = require('node:assert/strict');
const test = require('node:test');

test('live reseller usage sums active SSH bytes once and applies banked/reset totals', (t) => {
  const rows = [
    { id: 11, type: 'ssh', identifier: 'ssh-one', max_connections: 2, usageGb: 1.25, quota_gb: 5 },
    { id: 12, type: 'ssh', identifier: 'ssh-two', max_connections: 1, usageGb: 0.5, quota_gb: 2 },
    { id: 13, type: 'zivpn', usageGb: null, quota_gb: 1 }
  ];
  const xuiRows = [
    { id: 15, email: 'vless-client', quota_gb: null, usage_gb: 0, status: 'active' }
  ];
  const dbPath = require.resolve('../db/database');
  const clientsPath = require.resolve('../lib/clients');
  const systemPath = require.resolve('../lib/system');
  const quotaPath = require.resolve('../lib/quota');
  const previousDb = require.cache[dbPath];
  const previousClients = require.cache[clientsPath];
  const previousSystem = require.cache[systemPath];
  const previousQuota = require.cache[quotaPath];

  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prepare: (sql) => ({
        all: (resellerId) => sql.includes('FROM xui_clients') ? xuiRows : resellerId === 7 ? rows : []
      })
    }
  };
  require.cache[clientsPath] = {
    id: clientsPath,
    filename: clientsPath,
    loaded: true,
    exports: {
      clientUsageGb: (client) => client.type === 'ssh' ? client.usageGb : null
    }
  };
  require.cache[systemPath] = {
    id: systemPath,
    filename: systemPath,
    loaded: true,
    exports: {
      getOnlineSshCounts: () => new Map([['ssh-one', 3]])
    }
  };
  delete require.cache[quotaPath];

  t.after(() => {
    delete require.cache[quotaPath];
    if (previousQuota) require.cache[quotaPath] = previousQuota;
    if (previousDb) require.cache[dbPath] = previousDb;
    else delete require.cache[dbPath];
    if (previousClients) require.cache[clientsPath] = previousClients;
    else delete require.cache[clientsPath];
    if (previousSystem) require.cache[systemPath] = previousSystem;
    else delete require.cache[systemPath];
  });

  const quota = require('../lib/quota');
  const snapshot = quota.getResellerLiveUsage({
    id: 7,
    consumed_quota_gb: 0.75,
    quota_reset_offset_gb: 0.25,
    data_quota_gb: 10
  }, new Set(['vless-client']));

  assert.equal(snapshot.consumedTotalGb, 2.25);
  assert.equal(snapshot.consumedByDeletedGb, 0.75);
  assert.equal(snapshot.dataQuotaGb, 10);
  assert.equal(snapshot.allocatedQuotaGb, 8);
  assert.equal(snapshot.totalCommittedGb, 8.75);
  assert.equal(snapshot.onlineClientCount, 3);
  assert.equal(snapshot.onlineXuiClientCount, 1);
  assert.equal(snapshot.remainingQuotaGb, 1.25);
  assert.deepEqual(snapshot.clients, [
    { id: 11, type: 'ssh', usageGb: 1.25, quotaGb: 5, onlineCount: 3, maxConnections: 2 },
    { id: 12, type: 'ssh', usageGb: 0.5, quotaGb: 2, onlineCount: 0, maxConnections: 1 },
    { id: 13, type: 'zivpn', usageGb: null, quotaGb: 1, onlineCount: null, maxConnections: undefined }
  ]);
  assert.deepEqual(snapshot.xuiClients, [
    { id: 15, type: 'xui', email: 'vless-client', usageGb: 0, quotaGb: null, status: 'active', onlineCount: 1 }
  ]);

  const unlimited = quota.getResellerLiveUsage({
    id: 7,
    consumed_quota_gb: 0.75,
    quota_reset_offset_gb: 0.25,
    data_quota_gb: null
  }, new Set(['vless-client']));
  assert.equal(unlimited.remainingQuotaGb, null);
  assert.equal(unlimited.onlineClientCount, 3);
  assert.equal(unlimited.onlineXuiClientCount, 1);
  assert.equal(unlimited.xuiClients[0].onlineCount, 1);

  const exhausted = quota.getResellerLiveUsage({
    id: 7,
    consumed_quota_gb: 0.75,
    quota_reset_offset_gb: 0,
    data_quota_gb: 8
  });
  assert.equal(exhausted.remainingQuotaGb, 0);
});
