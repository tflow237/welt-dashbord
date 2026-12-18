const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseInboundJson,
  preserveExistingClients,
  stripInboundStats
} = require('../lib/xuiInboundConfig');

test('inbound config normalization validates required values and strips API metadata', () => {
  const inbound = parseInboundJson(JSON.stringify({
    id: 99,
    userId: 7,
    protocol: 'vless',
    port: 443,
    enable: true,
    settings: '{"clients":[],"decryption":"none"}',
    streamSettings: '{"network":"tcp"}'
  }), 4);

  assert.equal(inbound.id, 4);
  assert.equal(inbound.userId, undefined);
  assert.deepEqual(inbound.settings, { clients: [], decryption: 'none' });
  assert.deepEqual(inbound.streamSettings, { network: 'tcp' });
  assert.throws(() => parseInboundJson('{"protocol":"vless","port":70000}'), /port/);
});

test('inbound edits preserve existing client records and hide them from the editor', () => {
  const existing = {
    settings: JSON.stringify({ clients: [{ email: 'managed-user' }], decryption: 'none' })
  };
  const next = parseInboundJson(JSON.stringify({
    protocol: 'vless',
    port: 8443,
    settings: { clients: [], decryption: 'none' }
  }), 3);

  assert.deepEqual(preserveExistingClients(next, existing).settings, {
    clients: [{ email: 'managed-user' }],
    decryption: 'none'
  });
  assert.deepEqual(stripInboundStats(existing).settings, { decryption: 'none' });
});
