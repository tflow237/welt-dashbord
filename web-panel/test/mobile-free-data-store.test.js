const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const configPath = require.resolve('../config');
const storePath = require.resolve('../lib/mobileFreeDataStore');
const originalDb = require.cache[dbPath];
const originalConfig = require.cache[configPath];
const rows = new Map();
const devices = new Set();
const db = {
  prepare(query) {
    if (query.startsWith('SELECT value FROM panel_settings')) {
      return { get: (key) => rows.has(key) ? { value: rows.get(key) } : null };
    }
    if (query.includes('INSERT INTO panel_settings')) {
      return { run: (key, value) => rows.set(key, value) };
    }
    if (query.includes('DELETE FROM mobile_free_data_devices')) {
      return {
        run: (...hashes) => {
          if (!hashes.length) {
            devices.clear();
          } else {
            for (const hash of [...devices]) {
              if (!hashes.includes(hash)) devices.delete(hash);
            }
          }
        }
      };
    }
    throw new Error(`Unexpected query: ${query}`);
  },
  transaction: (callback) => callback
};

require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };
require.cache[configPath] = {
  id: configPath,
  filename: configPath,
  loaded: true,
  exports: { MOBILE_PROFILE_STORAGE_KEY: crypto.randomBytes(32).toString('base64') }
};
delete require.cache[storePath];
const store = require('../lib/mobileFreeDataStore');
const installationId = 'X'.repeat(43);
const profile = {
  Engine: 'ssh',
  ServerSSH: 'ssh.example.test:443',
  ConfigAuthData: 'free-user@private-password'
};

test('FREE DATA settings encrypt the profile and device list and load after saving', () => {
  const saved = store.saveSettings({
    profile,
    installationIds: [installationId, installationId],
    durationMinutes: 60
  });
  const stored = rows.get('mobile_free_data_v1');

  assert.equal(stored.includes('ssh.example.test'), false);
  assert.equal(stored.includes(installationId), false);
  assert.equal(stored.includes('private-password'), false);
  assert.equal(saved.installationIds.length, 1);
  assert.deepEqual(store.getSettings(), saved);
});

test('FREE DATA settings reject invalid durations and malformed device IDs', () => {
  assert.throws(() => store.saveSettings({
    profile,
    installationIds: [installationId],
    durationMinutes: 4
  }), /5 et 1440/);
  assert.throws(() => store.saveSettings({
    profile,
    installationIds: ['invalid'],
    durationMinutes: 60
  }), /ID d’installation invalide/);
});

test('removing an installation ID clears its key binding so an admin can reauthorize it', () => {
  const allowedHash = require('../lib/mobileIdentity').hashInstallationId(installationId);
  devices.add(allowedHash);
  devices.add('revoked-installation-hash');

  store.saveSettings({ profile, installationIds: [installationId], durationMinutes: 60 });
  assert.deepEqual([...devices], [allowedHash]);

  store.saveSettings({ profile, installationIds: [], durationMinutes: 60 });
  assert.equal(devices.size, 0);
});

test.after(() => {
  delete require.cache[storePath];
  delete require.cache[dbPath];
  delete require.cache[configPath];
  if (originalDb) require.cache[dbPath] = originalDb;
  if (originalConfig) require.cache[configPath] = originalConfig;
});
