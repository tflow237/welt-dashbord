const assert = require('node:assert/strict');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const originalDb = require.cache[dbPath];
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    prepare: () => ({ get: () => null, all: () => [], run: () => ({ changes: 0 }) }),
    transaction: (callback) => callback
  }
};

const mobileProfileStore = require('../lib/mobileProfileStore');
const originalGetTemplate = mobileProfileStore.getTemplate;
const xuiAccounts = require('../lib/xuiAccounts');
const originalRefreshUsage = xuiAccounts.refreshUsage;
const refreshUsageCalls = [];
const templates = {
  ssh: { Engine: 'ssh' },
  xray: { Engine: 'xray' },
  xray1: { Engine: 'xray' },
  v2ray1: { Engine: 'v2ray' },
  v2ray2: { Engine: 'v2ray' },
  xray2: { Engine: 'xray' }
};
mobileProfileStore.getTemplate = (slot) => templates[slot] || null;
xuiAccounts.refreshUsage = async (options) => refreshUsageCalls.push(options);

const { getAvailableProfileSlots, refreshMobileProfileUsage } = require('../routes/mobile');

test('mobile profile slots include only assigned, permitted engines and configured templates', () => {
  assert.deepEqual(
    getAvailableProfileSlots('xui', 'xray', ['xray1', 'v2ray1'], ['xray', 'v2ray'], 'xray1'),
    ['xray1', 'v2ray1']
  );
  assert.deepEqual(
    getAvailableProfileSlots('xui', 'xray', ['xray1', 'v2ray1'], ['xray'], 'xray1'),
    ['xray1']
  );
  assert.deepEqual(
    getAvailableProfileSlots('xui', 'xray', ['xray2', 'v2ray2'], ['xray', 'v2ray'], 'xray2'),
    ['xray2', 'v2ray2']
  );
});

test('SSH accounts expose only an allowed SSH profile', () => {
  assert.deepEqual(
    getAvailableProfileSlots('ssh', 'ssh', ['xray'], ['ssh', 'xray'], 'ssh'),
    ['ssh']
  );
  assert.deepEqual(
    getAvailableProfileSlots('ssh', 'ssh', ['ssh'], ['xray'], 'ssh'),
    []
  );
});

test('mobile profile sync refreshes usage only for the linked XUI panel', async () => {
  await refreshMobileProfileUsage({ type: 'xui', panel_id: 'secondary' });
  await refreshMobileProfileUsage({ type: 'xui' });
  await refreshMobileProfileUsage({ type: 'ssh' });

  assert.deepEqual(refreshUsageCalls, [
    { panelId: 'secondary' },
    { panelId: 'default' }
  ]);
});

test.after(() => {
  mobileProfileStore.getTemplate = originalGetTemplate;
  xuiAccounts.refreshUsage = originalRefreshUsage;
  delete require.cache[require.resolve('../routes/mobile')];
  delete require.cache[require.resolve('../lib/xuiAccounts')];
  delete require.cache[dbPath];
  if (originalDb) require.cache[dbPath] = originalDb;
});
