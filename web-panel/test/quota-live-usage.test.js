const assert = require('node:assert/strict');
const test = require('node:test');

test('live reseller usage sums active SSH bytes once and applies banked/reset totals', (t) => {
  const rows = [
    { id: 11, type: 'ssh', usageGb: 1.25, quota_gb: 5 },
    { id: 12, type: 'ssh', usageGb: 0.5, quota_gb: 2 },
    { id: 13, type: 'zivpn', usageGb: null, quota_gb: 1 }
  ];
  const xuiRows = [
    { id: 15, email: 'vless-client', quota_gb: null, usage_gb: 0, status: 'active' }
  ];
  const dbPath = require.resolve('../db/database');
  const clientsPath = require.resolve('../lib/clients');
  const quotaPath = require.resolve('../lib/quota');
  const previousDb = require.cache[dbPath];
  const previousClients = require.cache[clientsPath];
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
  delete require.cache[quotaPath];

  t.after(() => {
    delete require.cache[quotaPath];
    if (previousQuota) require.cache[quotaPath] = previousQuota;
    if (previousDb) require.cache[dbPath] = previousDb;
    else delete require.cache[dbPath];
    if (previousClients) require.cache[clientsPath] = previousClients;
    else delete require.cache[clientsPath];
  });

  const quota = require('../lib/quota');
  const snapshot = quota.getResellerLiveUsage({
    id: 7,
    consumed_quota_gb: 0.75,
    quota_reset_offset_gb: 0.25,
    data_quota_gb: 10
  });

  assert.equal(snapshot.consumedTotalGb, 2.25);
  assert.equal(snapshot.consumedByDeletedGb, 0.75);
  assert.equal(snapshot.dataQuotaGb, 10);
  assert.equal(snapshot.allocatedQuotaGb, 8);
  assert.equal(snapshot.totalCommittedGb, 8.75);
  assert.equal(snapshot.remainingQuotaGb, 1.25);
  assert.deepEqual(snapshot.clients, [
    { id: 11, usageGb: 1.25, quotaGb: 5 },
    { id: 12, usageGb: 0.5, quotaGb: 2 },
    { id: 13, usageGb: null, quotaGb: 1 }
  ]);
  assert.deepEqual(snapshot.xuiClients, [
    { id: 15, type: 'xui', email: 'vless-client', usageGb: 0, quotaGb: null, status: 'active' }
  ]);

  const unlimited = quota.getResellerLiveUsage({
    id: 7,
    consumed_quota_gb: 0.75,
    quota_reset_offset_gb: 0.25,
    data_quota_gb: null
  });
  assert.equal(unlimited.remainingQuotaGb, null);

  const exhausted = quota.getResellerLiveUsage({
    id: 7,
    consumed_quota_gb: 0.75,
    quota_reset_offset_gb: 0,
    data_quota_gb: 8
  });
  assert.equal(exhausted.remainingQuotaGb, 0);
});
