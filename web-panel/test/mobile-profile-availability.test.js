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
const templates = {
  ssh: { Engine: 'ssh' },
  xray: { Engine: 'xray' },
  v2ray1: { Engine: 'v2ray' },
  v2ray2: { Engine: 'v2ray' }
};
mobileProfileStore.getTemplate = (slot) => templates[slot] || null;

const { getAvailableProfileSlots } = require('../routes/mobile');

test('mobile profile slots include only assigned, permitted engines and configured templates', () => {
  assert.deepEqual(
    getAvailableProfileSlots('xui', 'xray', ['xray', 'v2ray1'], ['xray', 'v2ray'], 'xray'),
    ['xray', 'v2ray1']
  );
  assert.deepEqual(
    getAvailableProfileSlots('xui', 'xray', ['xray', 'v2ray1'], ['xray'], 'xray'),
    ['xray']
  );
  assert.deepEqual(
    getAvailableProfileSlots('xui', 'xray', ['xray', 'v2ray3'], ['xray', 'v2ray'], 'xray'),
    ['xray']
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

test.after(() => {
  mobileProfileStore.getTemplate = originalGetTemplate;
  delete require.cache[require.resolve('../routes/mobile')];
  delete require.cache[dbPath];
  if (originalDb) require.cache[dbPath] = originalDb;
});
