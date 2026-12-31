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
  listInbounds: async () => []
};
const resellerRows = [];
const clientRows = [];
let nextResellerId = 1;
let nextClientId = 1;
const db = {
  prepare(query) {
    if (query.startsWith('SELECT value FROM panel_settings')) {
      return { get: () => null };
    }
    if (query.includes('SELECT key, value FROM panel_settings')) {
      return { all: () => [] };
    }
    if (query.includes('SELECT email, reseller_id, quota_gb, usage_gb')) {
      return {
        all: () => clientRows.filter((row) => !row.deleted)
          .map(({ email, reseller_id, quota_gb, usage_gb }) => ({ email, reseller_id, quota_gb, usage_gb }))
      };
    }
    if (query.includes('FROM xui_clients x') && query.includes('LEFT JOIN resellers')) {
      return {
        all: () => clientRows.filter((row) => !row.deleted).map((row) => ({
          email: row.email,
          reseller_id: row.reseller_id,
          quota_gb: row.quota_gb,
          usage_gb: row.usage_gb,
          reseller_username: resellerRows.find((reseller) => reseller.id === row.reseller_id)?.username || null
        }))
      };
    }
    if (query.includes('SELECT id, username, protocols, mobile_profiles_json')) {
      return { all: () => resellerRows };
    }
    if (query.includes('SELECT * FROM resellers WHERE username = ?')) {
      return { get: (username) => resellerRows.find((row) => row.username === username) || null };
    }
    if (query.includes('INSERT INTO resellers')) {
      return {
        run: (username, password_hash, data_quota_gb, max_users, allowed_inbound_ids_json, xui_panel_id, notes) => {
          const row = {
            id: nextResellerId++,
            username,
            password_hash,
            data_quota_gb,
            max_users,
            protocols: '["xui"]',
            allowed_inbound_ids_json,
            xui_panel_id,
            mobile_profiles_json: '["xray","v2ray"]',
            password_setup_required: 1,
            status: 'active',
            notes
          };
          resellerRows.push(row);
          return { lastInsertRowid: row.id };
        }
      };
    }
    if (query.includes('SELECT * FROM resellers WHERE id = ?')) {
      return { get: (id) => resellerRows.find((row) => row.id === id) || null };
    }
    if (query.includes('UPDATE resellers')) {
      return {
        run: (protocols, allowed_inbound_ids_json, mobile_profiles_json, id) => {
          const row = resellerRows.find((item) => item.id === id);
          Object.assign(row, { protocols, allowed_inbound_ids_json, mobile_profiles_json });
        }
      };
    }
    if (query.includes('SELECT email FROM xui_clients WHERE reseller_id = ?')) {
      return { all: (resellerId) => clientRows.filter((row) => row.reseller_id === resellerId && !row.deleted).map(({ email }) => ({ email })) };
    }
    if (query.includes('INSERT INTO xui_clients')) {
      return {
        run: (reseller_id, panel_id, email, inbound_ids_json, quota_gb, expiry_date, usage_gb, last_up_bytes, last_down_bytes, status) => {
          clientRows.push({
            id: nextClientId++,
            reseller_id,
            panel_id,
            email,
            inbound_ids_json,
            quota_gb,
            expiry_date,
            usage_gb,
            last_up_bytes,
            last_down_bytes,
            mobile_engine: 'xray',
            status,
            deleted: 0
          });
        }
      };
    }
    if (query.includes('SELECT * FROM xui_clients WHERE email = ?')) {
      return { get: (email) => clientRows.find((row) => row.email.toLowerCase() === email.toLowerCase()) || null };
    }
    if (query.includes('SELECT COUNT(*) AS count FROM xui_clients')) {
      return { get: () => ({ count: clientRows.filter((row) => !row.deleted).length }) };
    }
    throw new Error(`Unexpected database query in test: ${query}`);
  },
  transaction: (callback) => () => callback()
};

function getResellerStats(reseller) {
  const rows = clientRows.filter((row) => row.reseller_id === reseller.id && !row.deleted);
  const count = rows.length;
  const totalCommittedGb = rows.reduce((total, row) => total + (row.quota_gb || 0), 0);
  return { activeClientCount: count, totalCommittedGb };
}

function mockedModule(id, exports) {
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

mockedModule(dbPath, db);
mockedModule(quotaPath, { getResellerStats });
mockedModule(auditPath, { log: () => {} });
mockedModule(apiPath, { createXuiApi: () => api });
mockedModule(metricsPath, {});

const xuiAccounts = require('../lib/xuiAccounts');
const validUuid = '72e392eb-c454-4b14-bb53-bdba943d94f7';

test('import preview groups VLESS clients by exact comment and ignores blank comments', async () => {
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => [
    { email: 'a@example.test', uuid: validUuid, protocol: 'vless', inboundId: 12, comment: 'Fabrice', totalGB: 5 * (1024 ** 3), traffic: { up: 0, down: 0 } },
    { email: 'b@example.test', uuid: validUuid, protocol: 'vless', inboundId: 12, comment: 'Fabrice', totalGB: 5 * (1024 ** 3), traffic: { up: 0, down: 0 } },
    { email: 'c@example.test', uuid: validUuid, protocol: 'vless', inboundId: 12, comment: 'Fabrice ', totalGB: 5 * (1024 ** 3), traffic: { up: 0, down: 0 } },
    { email: 'ignored@example.test', uuid: validUuid, protocol: 'vless', inboundId: 12, comment: '  ', totalGB: 0, traffic: { up: 0, down: 0 } }
  ];

  const groups = await xuiAccounts.getResellerImportPreview();
  assert.equal(groups.length, 2);
  const exact = groups.find((group) => group.username === 'Fabrice');
  const padded = groups.find((group) => group.username === 'Fabrice ');
  assert.equal(exact.clients.length, 2);
  assert.deepEqual(exact.inboundLabels, ['VLESS TLS :443']);
  assert.equal(exact.newClientCount, 2);
  assert.equal(exact.canImport, true);
  assert.equal(padded.clients.length, 1);
  assert.equal(padded.canImport, false);
  assert.match(padded.errors.join(' '), /commencer ou finir par un espace/);
});

test('panel synchronization preview detects linked quota and usage differences by email', async () => {
  const resellerCount = resellerRows.length;
  const clientCount = clientRows.length;
  resellerRows.push({
    id: 901,
    username: 'SyncOwner',
    protocols: '["xui"]',
    mobile_profiles_json: '["xray"]',
    data_quota_gb: 10,
    max_users: 10,
    xui_panel_id: 'default'
  });
  clientRows.push({
    id: 901,
    reseller_id: 901,
    panel_id: 'default',
    email: 'SYNC-CLIENT',
    quota_gb: 5,
    usage_gb: 0,
    deleted: 0
  });
  api.listClients = async () => [{
    email: 'sync-client',
    totalGB: 1024 ** 3,
    traffic: { up: 1024 ** 3, down: 1024 ** 3 }
  }];

  try {
    const preview = await xuiAccounts.getPanelSyncPreview('default');
    assert.equal(preview.matchedCount, 1);
    assert.equal(preview.quotaMismatchCount, 1);
    assert.equal(preview.usageMismatchCount, 1);
    assert.deepEqual(preview.differences[0], {
      email: 'SYNC-CLIENT',
      reseller_id: 901,
      quota_gb: 5,
      usage_gb: 0,
      reseller_username: 'SyncOwner',
      remoteFound: true,
      quotaGb: 1,
      usageGb: 2,
      quotaMismatch: true,
      usageMismatch: true
    });
  } finally {
    resellerRows.length = resellerCount;
    clientRows.length = clientCount;
  }
});

test('import preview blocks clients assigned to invalid or disabled inbounds', async () => {
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: false }
  ];
  api.listClients = async () => [
    { email: 'a@example.test', uuid: validUuid, protocol: 'vless', inboundId: 12, comment: 'Fabrice', totalGB: 0, traffic: { up: 0, down: 0 } }
  ];

  const [group] = await xuiAccounts.getResellerImportPreview();
  assert.equal(group.canImport, false);
  assert.match(group.errors.join(' '), /inbound absent, désactivé ou non-VLESS/);
});

test('import preview keeps long client IDs and spaces from existing 3x-ui accounts', async () => {
  const importedId = `Important Client ${'x'.repeat(90)}`;
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => [
    {
      email: importedId,
      uuid: validUuid,
      protocol: 'vless',
      inboundId: 12,
      comment: 'LongIdOwner',
      totalGB: 5 * (1024 ** 3),
      traffic: { up: 0, down: 0 }
    }
  ];

  const [group] = await xuiAccounts.getResellerImportPreview();
  assert.equal(group.canImport, true);
  assert.equal(group.clientSummaries[0].email, importedId);
  assert.equal(group.clientSummaries[0].state, 'À importer');
  await xuiAccounts.importResellersByComment(['LongIdOwner'], { type: 'admin', name: 'admin' });
  assert.equal(clientRows.find((client) => client.email === importedId).email, importedId);
});

test('confirmed import assigns all 88 existing clients and their quotas to one reseller', async () => {
  const clients = Array.from({ length: 88 }, (_, index) => ({
    email: `Important User ${index + 1} ${'x'.repeat(70)}`,
    uuid: validUuid,
    protocol: 'vless',
    inboundId: 12,
    comment: 'Important Reseller 88',
    totalGB: 5 * (1024 ** 3),
    expiryTime: 0,
    enable: true,
    traffic: { up: 0, down: 0 }
  }));
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => clients;

  const [preview] = await xuiAccounts.getResellerImportPreview();
  assert.equal(preview.clients.length, 88);
  assert.equal(preview.newClientCount, 88);
  assert.equal(preview.canImport, true);

  const result = await xuiAccounts.importResellersByComment(
    ['Important Reseller 88'],
    { type: 'admin', name: 'admin' }
  );
  assert.deepEqual(result, { importedResellers: 1, importedClients: 88 });
  const reseller = resellerRows.find((row) => row.username === 'Important Reseller 88');
  assert.equal(reseller.max_users, 88);
  assert.equal(reseller.data_quota_gb, 440);
  assert.equal(clientRows.filter((client) => client.reseller_id === reseller.id).length, 88);
});

test('import requires case-insensitive reseller name collisions to be selected separately', async () => {
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => ['Fabrice', 'fabrice'].map((comment, index) => ({
    email: `client-${index}`,
    uuid: validUuid,
    protocol: 'vless',
    inboundId: 12,
    comment,
    totalGB: 5 * (1024 ** 3),
    traffic: { up: 0, down: 0 }
  }));
  await assert.rejects(
    xuiAccounts.importResellersByComment(['Fabrice', 'fabrice'], { type: 'admin', name: 'admin' }),
    /séparément/
  );
});

test('import can use a custom reseller name to avoid a collision on another panel', async () => {
  const resellerCount = resellerRows.length;
  const clientCount = clientRows.length;
  const savedNextResellerId = nextResellerId;
  const savedNextClientId = nextClientId;
  resellerRows.push({
    id: 900,
    username: 'Fabrice',
    protocols: '["xui"]',
    mobile_profiles_json: '["xray"]',
    data_quota_gb: 10,
    max_users: 10,
    xui_panel_id: 'panel2'
  });
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => [
    {
      email: 'fabrice-client',
      uuid: validUuid,
      protocol: 'vless',
      inboundId: 12,
      comment: 'Fabrice',
      totalGB: 5 * (1024 ** 3),
      traffic: { up: 0, down: 0 }
    }
  ];

  try {
    const [preview] = await xuiAccounts.getResellerImportPreview('default');
    assert.equal(preview.canImport, false);
    assert.equal(preview.canRename, true);

    const result = await xuiAccounts.importResellersByComment(
      ['Fabrice'],
      { type: 'admin', name: 'admin' },
      'default',
      { Fabrice: 'Fabrice-Gabon' }
    );
    assert.deepEqual(result, { importedResellers: 1, importedClients: 1 });
    const importedReseller = resellerRows.find((row) => row.username === 'Fabrice-Gabon');
    assert.ok(importedReseller);
    assert.equal(importedReseller.xui_panel_id, 'default');
    assert.equal(resellerRows.find((row) => row.id === 900).xui_panel_id, 'panel2');
    assert.equal(clientRows.find((row) => row.email === 'fabrice-client').reseller_id, importedReseller.id);
  } finally {
    resellerRows.length = resellerCount;
    clientRows.length = clientCount;
    nextResellerId = savedNextResellerId;
    nextClientId = savedNextClientId;
  }
});

test('import rejects duplicate custom reseller names across selected groups', async () => {
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => ['Fabrice', 'Airtel'].map((comment, index) => ({
    email: `client-${index}`,
    uuid: validUuid,
    protocol: 'vless',
    inboundId: 12,
    comment,
    totalGB: 5 * (1024 ** 3),
    traffic: { up: 0, down: 0 }
  }));

  await assert.rejects(
    xuiAccounts.importResellersByComment(
      ['Fabrice', 'Airtel'],
      { type: 'admin', name: 'admin' },
      'default',
      { Fabrice: 'Shared', Airtel: 'shared' }
    ),
    /nom TFLOW différent/
  );
});

test('confirmed comment import creates a locked reseller and preserves XUI account data', async () => {
  api.listInbounds = async () => [
    { id: 12, remark: 'VLESS TLS', port: 443, protocol: 'vless', enable: true }
  ];
  api.listClients = async () => [
    {
      email: 'fabrice-client',
      uuid: validUuid,
      protocol: 'vless',
      inboundId: 12,
      comment: 'Fabrice',
      totalGB: 5 * (1024 ** 3),
      expiryTime: Date.now() + 86400000,
      enable: true,
      traffic: { up: 1024 ** 3, down: 2 * (1024 ** 3) }
    }
  ];

  const result = await xuiAccounts.importResellersByComment(['Fabrice'], { type: 'admin', name: 'admin' });
  assert.deepEqual(result, { importedResellers: 1, importedClients: 1 });
  const reseller = resellerRows.find((row) => row.username === 'Fabrice');
  assert.equal(reseller.password_setup_required, 1);
  assert.equal(reseller.data_quota_gb, 5);
  assert.deepEqual(JSON.parse(reseller.protocols), ['xui']);
  assert.deepEqual(JSON.parse(reseller.allowed_inbound_ids_json), [12]);
  assert.deepEqual(JSON.parse(reseller.mobile_profiles_json), ['xray', 'v2ray']);

  const account = clientRows.find((row) => row.email === 'fabrice-client');
  assert.equal(account.reseller_id, reseller.id);
  assert.equal(account.quota_gb, 5);
  assert.deepEqual(JSON.parse(account.inbound_ids_json), [12]);
  assert.equal(account.mobile_engine, 'xray');
  assert.equal(account.usage_gb, 3);

  const secondImport = await xuiAccounts.importResellersByComment(['Fabrice'], { type: 'admin', name: 'admin' });
  assert.deepEqual(secondImport, { importedResellers: 0, importedClients: 0 });
  assert.equal(clientRows.filter((client) => client.reseller_id === reseller.id).length, 1);
});

test.after(() => {
  delete require.cache[require.resolve('../lib/xuiAccounts')];
  for (const [id, original] of originalModules) {
    delete require.cache[id];
    if (original) require.cache[id] = original;
  }
});
