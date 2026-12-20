const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');

const template = fs.readFileSync(
  path.join(__dirname, '../views/partials/client_manager.ejs'),
  'utf8'
);

function renderClientManager(clients) {
  return ejs.render(template, {
    t: (key) => key,
    fmtData: (value) => `${value} Go`,
    createAction: '/reseller/clients',
    clientBase: '/reseller/clients',
    xuiClientBase: '/reseller/xui/clients',
    xuiCreateUrl: '/reseller/xui',
    xuiMobileEngines: ['xray', 'v2ray'],
    allowedProtocols: [{ key: 'ssh', label: 'SSH' }, { key: 'xui', label: 'VLESS' }],
    clients
  });
}

test('VLESS rows use a separate filter key and only XUI management actions', () => {
  const html = renderClientManager([{
    id: 1,
    type: 'xui',
    identifier: 'vless-client',
    status: 'active',
    quota_gb: 5,
    usageGb: 2,
    expiry_date: null,
    mobile_id_hash: null,
    mobile_engine: 'xray',
    inboundIds: [],
    usage_share_token_hash: 'existing-token-hash',
    onlineCount: 1
  }]);

  assert.match(html, /data-client-filter-row="xui-1"/);
  assert.match(html, /data-client-filter-type="xui"/);
  assert.match(html, /data-client-filter-online="1"/);
  assert.match(html, /data-live-xui-online-state/);
  assert.match(html, /clients\.connection_online/);
  assert.match(html, /href="\/reseller\/xui">xui\.reseller\.create<\/a>/);
  assert.match(html, /step="1" min="1" name="quotaGb"/);
  assert.match(html, /href="\/reseller\/xui\/clients\/1\/links"/);
  assert.match(html, /action="\/reseller\/xui\/clients\/1\/copy-usage-link"/);
  assert.match(html, /action="\/reseller\/xui\/clients\/1\/usage-link"/);
  assert.match(html, /action="\/reseller\/xui\/clients\/1\/revoke-usage-link"/);
  assert.match(html, /action="\/reseller\/xui\/clients\/1\/edit"/);
  assert.match(html, /action="\/reseller\/xui\/clients\/1\/toggle"/);
  assert.match(html, /action="\/reseller\/xui\/clients\/1\/delete"/);
  assert.doesNotMatch(html, /action="\/reseller\/clients\/1\/(?:password|usage-link|reset-usage|toggle-lock)/);
});

test('SSH and VLESS rows with the same database ID remain distinct', () => {
  const html = renderClientManager([
    {
      id: 1,
      type: 'ssh',
      identifier: 'ssh-client',
      status: 'active',
      quota_gb: 5,
      usageGb: 1,
      expiry_date: null,
      mobile_id_hash: null,
      max_connections: 1,
      onlineCount: 0,
      connectionInfo: [],
      password: null,
      usage_share_token_hash: null
    },
    {
      id: 1,
      type: 'xui',
      identifier: 'vless-client',
      status: 'active',
      quota_gb: 5,
      usageGb: 2,
      expiry_date: null,
      mobile_id_hash: null,
      mobile_engine: 'xray',
      inboundIds: []
    }
  ]);

  assert.match(html, /data-client-filter-row="1"/);
  assert.match(html, /data-client-filter-row="xui-1"/);
  assert.match(html, /data-live-client-id="1"/);
  assert.match(html, /data-live-client-id="xui-1"/);
});
