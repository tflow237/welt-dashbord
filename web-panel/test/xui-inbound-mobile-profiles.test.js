const assert = require('node:assert/strict');
const test = require('node:test');

const dbPath = require.resolve('../db/database');
const storePath = require.resolve('../lib/xuiInboundMobileProfiles');
const originalDb = require.cache[dbPath];
const records = new Map();
const db = {
  prepare(query) {
    if (query.includes('SELECT inbound_id, profile_slot')) {
      return {
        all: (panelId, ...inboundIds) => [...records.entries()]
          .filter(([key, row]) => row.panelId === panelId
            && (!inboundIds.length || inboundIds.includes(row.inboundId)))
          .map(([, row]) => ({ inbound_id: row.inboundId, profile_slot: row.profileSlot }))
      };
    }
    if (query.includes('INSERT INTO xui_inbound_mobile_profiles')) {
      return {
        run: (panelId, inboundId, profileSlot) => {
          records.set(`${panelId}:${inboundId}`, { panelId, inboundId, profileSlot });
        }
      };
    }
    if (query.includes('DELETE FROM xui_inbound_mobile_profiles')) {
      return {
        run: (panelId, inboundId) => records.delete(`${panelId}:${inboundId}`)
      };
    }
    throw new Error(`Unexpected query: ${query}`);
  }
};

require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };
delete require.cache[storePath];
const store = require('../lib/xuiInboundMobileProfiles');

test('mobile profiles are isolated by panel and inbound', () => {
  store.setForInbound('default', 1, 'v2ray1');
  store.setForInbound('default', 2, 'v2ray3');
  store.setForInbound('default', 3, 'XRAY');
  store.setForInbound('panel2', 1, 'v2ray2');

  assert.deepEqual(store.listForPanel('default'), { 1: 'v2ray1', 2: 'v2ray3', 3: 'xray' });
  assert.deepEqual(store.listForPanel('panel2'), { 1: 'v2ray2' });
  assert.equal(store.getSlotForAccount({
    panel_id: 'default',
    inbound_ids_json: '[2]'
  }), 'v2ray3');
});

test('accounts spanning inbounds with conflicting profile assignments fail explicitly', () => {
  store.setForInbound('default', 1, 'v2ray1');
  store.setForInbound('default', 2, 'v2ray2');

  assert.throws(() => store.getSlotForAccount({
    panel_id: 'default',
    inbound_ids_json: '[1,2]'
  }), /profils mobiles différents/);
  assert.equal(store.getSlotForAccount({
    panel_id: 'panel2',
    inbound_ids_json: '[1]'
  }), 'v2ray2');
});

test('clearing an inbound profile restores automatic selection and rejects unsupported engines', () => {
  store.setForInbound('default', 1, 'v2ray1');
  assert.equal(store.setForInbound('default', 1, ''), null);
  assert.equal(store.getSlotForAccount({
    panel_id: 'default',
    inbound_ids_json: '[1]'
  }), null);
  assert.throws(() => store.setForInbound('default', 1, 'ssh'), /XRAY/);
});

test.after(() => {
  delete require.cache[storePath];
  delete require.cache[dbPath];
  if (originalDb) require.cache[dbPath] = originalDb;
});
