const assert = require('node:assert/strict');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const configPath = require.resolve('../config');
const originalDb = require.cache[dbPath];
const originalConfig = require.cache[configPath];
const rows = new Map();
const db = {
  prepare(query) {
    if (query.startsWith('SELECT value FROM panel_settings')) {
      return { get: (key) => rows.has(key) ? { value: rows.get(key) } : null };
    }
    if (query.includes('INSERT INTO panel_settings')) {
      return { run: (key, value) => rows.set(key, value) };
    }
    throw new Error(`Unexpected query: ${query}`);
  }
};

require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: { USAGE_LINK_ENCRYPTION_KEY: 'test-xui-settings-encryption-key', SESSION_SECRET: 'test-session' }
};

const store = require('../lib/xuiPanelStore');

test('default panel credentials are encrypted at rest and can be loaded after save', () => {
  const settings = {
    id: 'default',
    name: '3x-ui',
    url: 'https://xui.example.test/base',
    allowedHosts: ['xui.example.test'],
    token: 'private-api-token',
    username: 'operator',
    password: 'private-password',
    tlsServerName: ''
  };

  store.saveDefaultPanelConfig(settings);

  const [storedValue] = [...rows.values()];
  assert.equal(storedValue.includes('private-api-token'), false);
  assert.equal(storedValue.includes('private-password'), false);
  assert.deepEqual(store.getDefaultPanelConfig(), settings);
});

test.after(() => {
  delete require.cache[require.resolve('../lib/xuiPanelStore')];
  delete require.cache[dbPath];
  delete require.cache[configPath];
  if (originalDb) require.cache[dbPath] = originalDb;
  if (originalConfig) require.cache[configPath] = originalConfig;
});
