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
          records.set(`${panelId}:${inboundId}:${profileSlot}`, { panelId, inboundId, profileSlot });
        }
      };
    }
    if (query.includes('DELETE FROM xui_inbound_mobile_profiles')) {
      return {
        run: (panelId, inboundId) => {
          for (const [key, row] of records.entries()) {
            if (row.panelId === panelId && row.inboundId === inboundId) records.delete(key);
          }
        }
      };
    }
    throw new Error(`Unexpected query: ${query}`);
  },
  transaction: (callback) => callback
};

require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };
delete require.cache[storePath];
const store = require('../lib/xuiInboundMobileProfiles');

test('one inbound can offer two mobile profiles and account engine selects the matching slot', () => {
  records.clear();
  assert.deepEqual(store.setForInbound('default', 1, ['v2ray1', 'XRAY1']), ['xray1', 'v2ray1']);
  store.setForInbound('default', 2, 'v2ray3');
  store.setForInbound('panel2', 1, 'v2ray2');

  assert.deepEqual(store.listForPanel('default'), { 1: ['xray1', 'v2ray1'], 2: ['v2ray3'] });
  assert.deepEqual(store.listForPanel('panel2'), { 1: ['v2ray2'] });
  const account = {
    panel_id: 'default',
    inbound_ids_json: '[1]'
  };
  assert.deepEqual(store.getSlotsForAccount(account), ['xray1', 'v2ray1']);
  assert.equal(store.getSlotForAccount(account, 'xray'), 'xray1');
  assert.equal(store.getSlotForAccount(account, 'v2ray'), 'v2ray1');
  assert.equal(store.getSlotForAccount({
    panel_id: 'default',
    inbound_ids_json: '[2]'
  }), 'v2ray3');
});

test('accounts spanning inbounds require at least one common profile slot', () => {
  records.clear();
  store.setForInbound('default', 1, ['xray1', 'v2ray1']);
  store.setForInbound('default', 2, ['xray1']);

  assert.deepEqual(store.getSlotsForAccount({
    panel_id: 'default',
    inbound_ids_json: '[1,2]'
  }), ['xray1']);
  store.setForInbound('default', 2, 'v2ray2');
  assert.throws(() => store.getSlotForAccount({
    panel_id: 'default',
    inbound_ids_json: '[1,2]'
  }), /profil mobile commun/);
});

test('an inbound accepts at most two different profiles and clearing removes all assignments', () => {
  records.clear();
  assert.throws(() =>   store.setForInbound('default', 1, ['xray1', 'v2ray1', 'v2ray2']), /maximum deux/);
  assert.throws(() => store.setForInbound('default', 1, ['xray1', 'xray']), /doivent être différents/);
  store.setForInbound('default', 1, ['xray1', 'v2ray1']);
  assert.deepEqual(store.setForInbound('default', 1, []), []);
  assert.deepEqual(store.getSlotsForAccount({
    panel_id: 'default',
    inbound_ids_json: '[1]'
  }), []);
  assert.throws(() => store.setForInbound('default', 1, 'ssh'), /XRAY/);
});

test.after(() => {
  delete require.cache[storePath];
  delete require.cache[dbPath];
  if (originalDb) require.cache[dbPath] = originalDb;
});
