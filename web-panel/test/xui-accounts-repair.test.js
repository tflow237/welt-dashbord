const test = require('node:test');
const assert = require('node:assert/strict');

test('usage refresh synchronizes XUI quotas and consumption and repairs legacy quota units', async (t) => {
  const modulePaths = [
    '../db/database',
    '../config',
    '../lib/audit',
    '../lib/quota',
    '../lib/xuiApi',
    '../lib/xuiAccounts'
  ].map((path) => require.resolve(path));
  const previousModules = modulePaths.map((path) => require.cache[path]);
  const account = {
    id: 3,
    reseller_id: 7,
    email: 'legacy-client',
    inbound_ids_json: '[12]',
    quota_gb: 5,
    usage_gb: 0,
    last_up_bytes: 0,
    last_down_bytes: 0,
    status: 'locked_expired',
    expiry_date: null
  };
  const writes = [];
  const remoteUpdates = [];
  let remoteTotalBytes = 1024 ** 3;
  const dbPath = modulePaths[0];
  const configPath = modulePaths[1];
  const auditPath = modulePaths[2];
  const quotaPath = modulePaths[3];

  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prepare: (sql) => ({
        get: () => sql.includes('FROM resellers') ? { status: 'active' } : null,
        all: () => sql.includes('FROM xui_clients') ? [account] : [],
        run: (...args) => writes.push({ sql, args })
      }),
      transaction: (callback) => callback
    }
  };
  require.cache[configPath] = {
    id: configPath,
    filename: configPath,
    loaded: true,
    exports: {
      XUI_API_URL: 'http://127.0.0.1:2053/base',
      XUI_API_TOKEN: 'test-token',
      USAGE_LINK_ENCRYPTION_KEY: 'test-usage-link-encryption-key'
    }
  };
  require.cache[auditPath] = {
    id: auditPath,
    filename: auditPath,
    loaded: true,
    exports: { log: (...args) => writes.push({ audit: args }) }
  };
  require.cache[quotaPath] = {
    id: quotaPath,
    filename: quotaPath,
    loaded: true,
    exports: {}
  };

  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (String(url).endsWith('/panel/api/inbounds/list')) {
      return new Response(JSON.stringify({
        success: true,
        obj: [{
          id: 12,
          protocol: 'vless',
          settings: JSON.stringify({
            clients: [{
              email: account.email,
              id: 'legacy-uuid',
              totalGB: remoteTotalBytes,
              enable: false
            }]
          }),
          clientStats: [{
            email: account.email,
            uuid: 'legacy-uuid',
            total: remoteTotalBytes,
            enable: false,
            up: 1024,
            down: 2048
          }]
        }]
      }), { status: 200 });
    }
    if (String(url).endsWith('/panel/api/inbounds/get/12')) {
      return new Response(JSON.stringify({
        success: true,
        obj: {
          id: 12,
          protocol: 'vless',
          settings: JSON.stringify({
            clients: [{
              email: account.email,
              id: 'legacy-uuid',
              totalGB: remoteTotalBytes,
              enable: false
            }]
          })
        }
      }), { status: 200 });
    }
    if (String(url).endsWith('/panel/api/inbounds/updateClient/legacy-uuid')) {
      const body = JSON.parse(options.body);
      remoteUpdates.push(JSON.parse(body.settings).clients[0]);
      return new Response(JSON.stringify({ success: true, obj: null }), { status: 200 });
    }
    throw new Error(`Unexpected XUI request: ${url}`);
  };

  delete require.cache[modulePaths[4]];
  delete require.cache[modulePaths[5]];
  const xuiAccounts = require('../lib/xuiAccounts');
  t.after(() => {
    global.fetch = originalFetch;
    for (let index = 0; index < modulePaths.length; index += 1) {
      delete require.cache[modulePaths[index]];
      if (previousModules[index]) require.cache[modulePaths[index]] = previousModules[index];
    }
  });

  const syncedQuotaCount = await xuiAccounts.refreshUsage({ force: true });

  assert.deepEqual(syncedQuotaCount, { syncedQuotaCount: 1, syncedUsageCount: 1 });
  assert.deepEqual(remoteUpdates, [{
    email: account.email,
    id: 'legacy-uuid',
    totalGB: 1024 ** 3,
    enable: true
  }]);
  assert.ok(writes.some(({ sql, args }) =>
    typeof sql === 'string' && sql.includes('SET quota_gb = ?, status = ?') && args[0] === 1));
  assert.ok(writes.some(({ sql, args }) =>
    typeof sql === 'string' && sql.includes('SET usage_gb = ?') && args[3] === 'active'));
  assert.ok(writes.some(({ audit }) => audit && audit[2] === 'xui_quota_sync'));

  account.quota_gb = 5;
  account.status = 'locked_expired';
  remoteTotalBytes = 5;
  const repairedQuotaCount = await xuiAccounts.refreshUsage({ force: true });

  assert.deepEqual(repairedQuotaCount, { syncedQuotaCount: 1, syncedUsageCount: 1 });
  assert.deepEqual(remoteUpdates[1], {
    email: account.email,
    id: 'legacy-uuid',
    totalGB: 5 * (1024 ** 3),
    enable: true
  });
  assert.ok(writes.some(({ audit }) => audit && audit[2] === 'xui_quota_unit_repair'));
});
