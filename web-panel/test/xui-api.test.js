const test = require('node:test');
const assert = require('node:assert/strict');
const { createXuiApi, normalizeBaseUrl } = require('../lib/xuiApi');

test('XUI API only accepts loopback base URLs', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:2053/secret').href, 'http://127.0.0.1:2053/secret/');
  assert.throws(() => normalizeBaseUrl('https://example.com/panel'), /loopback/);
  assert.throws(() => normalizeBaseUrl('http://user:pass@localhost:2053/'), /identifiants/);
});

test('XUI API sends its bearer token server-side and unwraps the standard envelope', async () => {
  let captured;
  const api = createXuiApi({
    baseUrl: 'http://127.0.0.1:2053/private-path',
    token: 'test-token',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      return new Response(JSON.stringify({ success: true, msg: '', obj: [{ id: 7 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  assert.deepEqual(await api.listInbounds(), [{ id: 7 }]);
  assert.equal(captured.url, 'http://127.0.0.1:2053/private-path/panel/api/inbounds/list');
  assert.equal(captured.options.headers.Authorization, 'Bearer test-token');
});

test('XUI API reports application-level failures explicitly', async () => {
  const api = createXuiApi({
    baseUrl: 'http://localhost:2053/',
    token: 'test-token',
    fetchImpl: async () => new Response(JSON.stringify({ success: false, msg: 'bad token' }), { status: 200 })
  });

  await assert.rejects(api.listInbounds(), /bad token/);
});

test('XUI API uses the supported inbound enable endpoint', async () => {
  let captured;
  const api = createXuiApi({
    baseUrl: 'http://localhost:2053/',
    token: 'test-token',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      return new Response(JSON.stringify({ success: true, obj: null }), { status: 200 });
    }
  });

  await api.setInboundEnabled(12, false);
  assert.equal(captured.url, 'http://localhost:2053/panel/api/inbounds/setEnable/12');
  assert.deepEqual(JSON.parse(captured.options.body), { enable: false });
});
