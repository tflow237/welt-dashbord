const assert = require('node:assert/strict');
const test = require('node:test');

const paths = [
  '../db/database',
  '../config',
  '../lib/audit',
  '../lib/quota',
  '../lib/xuiApi',
  '../lib/xuiAccounts'
].map((path) => require.resolve(path));
const previousModules = paths.map((path) => require.cache[path]);
const reseller = {
  id: 7,
  status: 'active',
  protocols: '["xui"]',
  allowed_inbound_ids_json: '[12]',
  mobile_profiles_json: '["xray","v2ray"]'
};
const inboundRows = [
  { id: 12, protocol: 'vless', enable: true, remark: 'VLESS TLS', port: 443 },
  { id: 13, protocol: 'trojan', enable: true, remark: 'Trojan', port: 8443 }
];
const createdClients = [];
const savedAccounts = [];
let inboundMobileProfileSlots = [];

const mockModules = new Map([
  [paths[0], {
    prepare(sql) {
      if (sql.includes('FROM resellers WHERE id = ?')) return { get: () => reseller };
      if (sql.includes('SELECT id FROM xui_clients WHERE email =')) return { get: () => null };
      if (sql.includes('SELECT inbound_id, profile_slot')) {
        return {
          all: (panelId, ...inboundIds) => inboundMobileProfileSlots
            .filter((row) => row.panelId === panelId
              && (!inboundIds.length || inboundIds.includes(row.inbound_id)))
            .map((row) => ({ inbound_id: row.inbound_id, profile_slot: row.profile_slot }))
        };
      }
      if (sql.includes('SELECT * FROM xui_clients WHERE deleted = 0')) return { all: () => [] };
      if (sql.includes('INSERT INTO xui_clients')) {
        return {
          run: (...values) => {
            savedAccounts.push(values);
            return { lastInsertRowid: savedAccounts.length };
          }
        };
      }
      if (sql.includes('SELECT * FROM xui_clients WHERE id = ?')) {
        return { get: () => ({ id: savedAccounts.length, reseller_id: reseller.id }) };
      }
      return { get: () => null, all: () => [], run: () => ({}) };
    },
    transaction: (callback) => callback
  }],
  [paths[1], {
    XUI_API_URL: 'http://127.0.0.1:2053/base',
    XUI_API_TOKEN: 'test-token',
    USAGE_LINK_ENCRYPTION_KEY: 'test-usage-link-encryption-key'
  }],
  [paths[2], { log: () => {} }],
  [paths[3], { assertCanCreateClient: () => {} }],
  [paths[4], {
    createXuiApi: () => ({
      isConfigured: true,
      getConfigurationError: () => null,
      listInbounds: async () => inboundRows,
      listClients: async () => [],
      createClient: async (payload) => createdClients.push(payload)
    })
  }]
]);

for (const [path, exports] of mockModules) {
  require.cache[path] = { id: path, filename: path, loaded: true, exports };
}

const xuiAccounts = require('../lib/xuiAccounts');
const usageShare = require('../lib/usageShare');

test('reseller VLESS creation uses the selected active VLESS inbound only', async () => {
  inboundMobileProfileSlots = [];
  await xuiAccounts.createClient(7, {
    name: 'Important Client 2026',
    inboundIds: '12',
    quotaGb: '5'
  }, { type: 'reseller', name: 'reseller' });

  assert.equal(createdClients.length, 1);
  assert.deepEqual(createdClients[0].inboundIds, [12]);
  assert.equal(createdClients[0].client.email, 'Important Client 2026');
  assert.match(createdClients[0].client.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.deepEqual(JSON.parse(savedAccounts[0][3]), [12]);
  assert.equal(usageShare.decryptToken(savedAccounts[0][9], savedAccounts[0][8]).length, 64);

  await assert.rejects(
    xuiAccounts.createClient(7, {
      email: 'trojan-client',
      inboundIds: '13'
    }, { type: 'reseller', name: 'reseller' }),
    /inbound VLESS actif/
  );
  assert.equal(createdClients.length, 1);
});

test('reseller selects an inbound mobile engine and unsupported assignments are rejected', async () => {
  createdClients.length = 0;
  savedAccounts.length = 0;
  inboundMobileProfileSlots = [
    { panelId: 'default', inbound_id: 12, profile_slot: 'xray' },
    { panelId: 'default', inbound_id: 12, profile_slot: 'v2ray1' }
  ];

  await xuiAccounts.createClient(7, {
    name: 'V2Ray Client',
    inboundIds: '12',
    mobileEngine: 'v2ray'
  }, { type: 'reseller', name: 'reseller' });

  assert.equal(savedAccounts[0][7], 'v2ray');
  assert.equal(createdClients.length, 1);

  inboundMobileProfileSlots = [{ panelId: 'default', inbound_id: 12, profile_slot: 'xray' }];
  await assert.rejects(
    xuiAccounts.createClient(7, {
      name: 'Unavailable Engine',
      inboundIds: '12',
      mobileEngine: 'v2ray'
    }, { type: 'reseller', name: 'reseller' }),
    /n’est pas attribué/
  );
  assert.equal(createdClients.length, 1);
});

test.after(() => {
  delete require.cache[require.resolve('../lib/xuiAccounts')];
  for (let index = 0; index < paths.length; index += 1) {
    delete require.cache[paths[index]];
    if (previousModules[index]) require.cache[paths[index]] = previousModules[index];
  }
});