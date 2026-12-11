const assert = require('node:assert/strict');
const test = require('node:test');

const mobileIdentity = require('../lib/mobileIdentity');

test('installation IDs are normalized and stored only as a SHA-256 digest', () => {
  const installationId = 'A'.repeat(43);

  assert.equal(mobileIdentity.normalizeInstallationId(` ${installationId} `), installationId);
  const digest = mobileIdentity.hashInstallationId(installationId);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, installationId);
  assert.equal(mobileIdentity.hashInstallationId(installationId), digest);
});

test('blank installation IDs are optional and malformed IDs are rejected', () => {
  assert.equal(mobileIdentity.normalizeInstallationId('  '), null);
  assert.throws(() => mobileIdentity.normalizeInstallationId('not-an-installation-id'), /ID d’installation invalide/);
});
