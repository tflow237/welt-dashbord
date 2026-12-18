const test = require('node:test');
const assert = require('node:assert/strict');

const dbPath = require.resolve('../db/database');
const quotaPath = require.resolve('../lib/quota');
const originalDb = require.cache[dbPath];
const originalQuota = require.cache[quotaPath];

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    prepare: (sql) => ({
      get: () => ({ total: sql.includes('xui_clients') ? 3 : 2 })
    })
  }
};

const quota = require('../lib/quota');

test('reseller allocation totals include XUI client quotas', () => {
  assert.equal(quota.getAllocatedQuotaSum(7), 5);
});

test.after(() => {
  delete require.cache[dbPath];
  delete require.cache[quotaPath];
  if (originalDb) require.cache[dbPath] = originalDb;
  if (originalQuota) require.cache[quotaPath] = originalQuota;
});
