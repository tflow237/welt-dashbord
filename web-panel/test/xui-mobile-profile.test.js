const assert = require('node:assert/strict');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const quotaPath = require.resolve('../lib/quota');
const auditPath = require.resolve('../lib/audit');
const apiPath = require.resolve('../lib/xuiApi');
const metricsPath = require.resolve('../lib/xuiMetrics');
const originalModules = new Map([
  [dbPath, require.cache[dbPath]],
  [quotaPath, require.cache[quotaPath]],
  [auditPath, require.cache[auditPath]],
  [apiPath, require.cache[apiPath]],
  [metricsPath, require.cache[metricsPath]]
]);

const api = {
  isConfigured: true,
  getConfigurationError: () => null,
  listClients: async () => [],
  getClientLinks: async () => []
};

function mockedModule(id, exports) {
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

mockedModule(dbPath, { prepare: () => ({ get: () => null, all: () => [] }) });
mockedModule(quotaPath, {});
mockedModule(auditPath, {});
mockedModule(apiPath, { createXuiApi: () => api });
mockedModule(metricsPath, {});

const xuiAccounts = require('../lib/xuiAccounts');

test('mobile VLESS profile resolves the linked 3x-ui account UUID by email', async () => {
  api.listClients = async () => [
    { email: 'other@example.test', id: 'f9e4f330-5d1e-4e8c-a498-e34f2fd01234' },
    { email: 'Client@example.test', id: '72e392eb-c454-4b14-bb53-bdba943d94f7' }
  ];

  assert.equal(await xuiAccounts.getClientUuid('client@example.test'), '72e392eb-c454-4b14-bb53-bdba943d94f7');
});

test('mobile VLESS profile rejects missing or ambiguous 3x-ui UUIDs', async () => {
  api.listClients = async () => [{ email: 'client@example.test', id: 'not-a-uuid' }];
  await assert.rejects(xuiAccounts.getClientUuid('client@example.test'), /Aucun UUID client valide/);

  api.listClients = async () => [
    { email: 'client@example.test', id: '72e392eb-c454-4b14-bb53-bdba943d94f7' },
    { email: 'client@example.test', id: 'f9e4f330-5d1e-4e8c-a498-e34f2fd01234' }
  ];
  await assert.rejects(xuiAccounts.getClientUuid('client@example.test'), /plusieurs UUID différents/);
});

test('mobile VLESS profile can resolve the XUI UUID from a generated VLESS link', async () => {
  api.listClients = async () => [{ email: 'client@example.test' }];
  api.getClientLinks = async () => [
    'vless://72e392eb-c454-4b14-bb53-bdba943d94f7@example.test:443?security=tls',
    'vless://72e392eb-c454-4b14-bb53-bdba943d94f7@example.test:8443?security=tls'
  ];

  assert.equal(await xuiAccounts.getClientUuid('client@example.test'), '72e392eb-c454-4b14-bb53-bdba943d94f7');
});

test.after(() => {
  delete require.cache[require.resolve('../lib/xuiAccounts')];
  for (const [id, original] of originalModules) {
    delete require.cache[id];
    if (original) require.cache[id] = original;
  }
});
