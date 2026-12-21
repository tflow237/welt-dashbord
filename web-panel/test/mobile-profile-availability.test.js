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
  xray1: { Engine: 'xray' },
  v2ray1: { Engine: 'v2ray' },
  v2ray2: { Engine: 'v2ray' },
  xray2: { Engine: 'xray' }
};
mobileProfileStore.getTemplate = (slot) => templates[slot] || null;

const { getAvailableProfileSlots } = require('../routes/mobile');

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

test.after(() => {
  mobileProfileStore.getTemplate = originalGetTemplate;
  delete require.cache[require.resolve('../routes/mobile')];
  delete require.cache[dbPath];
  if (originalDb) require.cache[dbPath] = originalDb;
});
