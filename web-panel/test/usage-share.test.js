const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const clientsPath = require.resolve('../lib/clients');
const originalDb = require.cache[dbPath];
const originalClients = require.cache[clientsPath];
let databaseReads = 0;
let fixture = null;
let xuiFixture = null;
let lookupHash = null;
let updateCalls = [];

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    prepare: (sql) => ({
      get: (hash) => {
        databaseReads += 1;
        lookupHash = hash;
        return sql.includes('FROM xui_clients') ? xuiFixture : fixture;
      },
      run: (...args) => {
        updateCalls.push(args);
        return { changes: 1 };
      }
    })
  }
};
require.cache[clientsPath] = {
  id: clientsPath,
  filename: clientsPath,
  loaded: true,
  exports: {
    clientUsageGb: (client) => client.type === 'ssh' ? 1.25 : null
  }
};

const usageShare = require('../lib/usageShare');

test('usage-share tokens are unguessable and only their hash is stored', () => {
  const { token, tokenHash } = usageShare.createTokenPair();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.notEqual(tokenHash, token);
  assert.throws(() => usageShare.hashToken('short'), /invalide/);
});

test('share links follow the account expiry date and reject malformed dates', () => {
  assert.equal(usageShare.isExpiredDate(null, '2026-12-16'), false);
  assert.equal(usageShare.isExpiredDate('2026-12-16', '2026-12-16'), false);
  assert.equal(usageShare.isExpiredDate('2026-12-15', '2026-12-16'), true);
  assert.throws(() => usageShare.isExpiredDate('2026-02-31', '2026-12-16'), /Date d’expiration invalide/);
});

test('rotating a link stores its hash and encrypted token; revoking clears both', () => {
  updateCalls = [];
  const token = usageShare.rotateForClient(21);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0][2], 21);
  assert.equal(updateCalls[0][0], usageShare.hashToken(token));
  assert.notEqual(updateCalls[0][0], token);
  assert.equal(usageShare.decryptToken(updateCalls[0][1], updateCalls[0][0]), token);

  usageShare.revokeForClient(21);
  assert.deepEqual(updateCalls[1], [21]);
});

test('public snapshot contains only the requested account usage fields', () => {
  const { token, tokenHash } = usageShare.createTokenPair();
  fixture = {
    id: 8,
    type: 'ssh',
    identifier: 'client-name',
    quota_gb: 3,
    expiry_date: '2099-12-31',
    deleted: 0,
    mobile_public_key: 'must-not-be-exposed',
    password: 'must-not-be-exposed'
  };
  databaseReads = 0;

  const snapshot = usageShare.findPublicSnapshot(token, '2099-01-01');

  assert.deepEqual(snapshot, {
    name: 'client-name',
    usedGb: 1.25,
    quotaGb: 3,
    remainingGb: 1.75,
    expiryDate: '2099-12-31'
  });
  assert.equal(lookupHash, tokenHash);
  assert.equal(JSON.stringify(snapshot).includes(token), false);
  assert.equal(JSON.stringify(snapshot).includes('must-not-be-exposed'), false);
  assert.equal(databaseReads, 1);
});

test('public links are rejected for invalid, expired, and deleted clients', () => {
  const { token } = usageShare.createTokenPair();
  databaseReads = 0;
  assert.equal(usageShare.findPublicSnapshot('invalid'), null);
  assert.equal(databaseReads, 0);

  fixture = {
    id: 8,
    type: 'ssh',
    identifier: 'client-name',
    quota_gb: 3,
    expiry_date: '2026-12-15',
    deleted: 0
  };
  assert.equal(usageShare.findPublicSnapshot(token, '2026-12-16'), null);

  fixture = { ...fixture, expiry_date: null, deleted: 1 };
  assert.equal(usageShare.findPublicSnapshot(token, '2026-12-16'), null);
});

test('public quota snapshot supports unlimited accounts and ZiVPN without exposing its password', () => {
  const { token } = usageShare.createTokenPair();
  fixture = {
    id: 14,
    type: 'zivpn',
    identifier: 'secret-zivpn-password',
    quota_gb: null,
    expiry_date: null,
    deleted: 0
  };

  const snapshot = usageShare.findPublicSnapshot(token, '2026-12-16');

  assert.deepEqual(snapshot, {
    name: 'Compte ZiVPN #14',
    usedGb: null,
    quotaGb: null,
    remainingGb: null,
    expiryDate: null
  });
  assert.equal(JSON.stringify(snapshot).includes('secret-zivpn-password'), false);
});

test('public VLESS snapshot reads only usage fields for the matching private token', () => {
  const { token, tokenHash } = usageShare.createTokenPair();
  fixture = null;
  xuiFixture = {
    id: 33,
    email: 'vless-client',
    quota_gb: 8,
    usage_gb: 5,
    expiry_date: '2099-12-31',
    deleted: 0,
    mobile_public_key: 'must-not-be-exposed'
  };
  databaseReads = 0;

  const snapshot = usageShare.findPublicSnapshot(token, '2099-01-01');

  assert.deepEqual(snapshot, {
    name: 'vless-client',
    usedGb: 5,
    quotaGb: 8,
    remainingGb: 3,
    expiryDate: '2099-12-31'
  });
  assert.equal(lookupHash, tokenHash);
  assert.equal(databaseReads, 2);
  assert.equal(JSON.stringify(snapshot).includes('must-not-be-exposed'), false);
});

test.after(() => {
  delete require.cache[dbPath];
  delete require.cache[clientsPath];
  if (originalDb) require.cache[dbPath] = originalDb;
  if (originalClients) require.cache[clientsPath] = originalClients;
  delete require.cache[require.resolve('../lib/usageShare')];
});
