const test = require('node:test');
const assert = require('node:assert/strict');
const { createXuiApi, normalizeBaseUrl } = require('../lib/xuiApi');

test('XUI API accepts loopback or explicitly allowed remote HTTPS base URLs', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:2053/secret').href, 'http://127.0.0.1:2053/secret/');
  assert.throws(() => normalizeBaseUrl('https://xui.example.com/panel'), /XUI_API_ALLOWED_HOSTS/);
  assert.equal(
    normalizeBaseUrl('https://xui.example.com/panel', 'xui.example.com,other.example.com').href,
    'https://xui.example.com/panel/'
  );
  assert.throws(
    () => normalizeBaseUrl('http://xui.example.com/panel', 'xui.example.com'),
    /HTTPS/
  );
  assert.throws(
    () => normalizeBaseUrl('https://xui.example.com/panel', 'other.example.com'),
    /XUI_API_ALLOWED_HOSTS/
  );
  assert.throws(() => normalizeBaseUrl('http://user:pass@localhost:2053/'), /identifiants/);
});

test('XUI API permits a verified TLS certificate name for a loopback HTTPS connection', () => {
  const api = createXuiApi({
    baseUrl: 'https://127.0.0.1:14764/secret',
    tlsServerName: 'welt.tflow237.site',
    token: 'test-token',
    fetchImpl: async () => new Response(JSON.stringify({ success: true, obj: [] }), { status: 200 })
  });
  assert.equal(api.isConfigured, true);

  const invalid = createXuiApi({
    baseUrl: 'https://127.0.0.1:14764/secret',
    tlsServerName: 'invalid host',
    token: 'test-token',
    fetchImpl: async () => new Response()
  });
  assert.match(invalid.getConfigurationError().message, /TLS_SERVER_NAME/);
});

test('XUI API sends its bearer token to an explicitly allowed remote HTTPS host', async () => {
  let captured;
  const api = createXuiApi({
    baseUrl: 'https://xui.example.com:8443/private-path',
    allowedHosts: 'xui.example.com',
    token: 'test-token',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      return new Response(JSON.stringify({ success: true, obj: [] }), { status: 200 });
    }
  });

  assert.equal(api.isConfigured, true);
  assert.deepEqual(await api.listInbounds(), []);
  assert.equal(
    captured.url,
    'https://xui.example.com:8443/private-path/panel/api/inbounds/list'
  );
  assert.equal(captured.options.headers.Authorization, 'Bearer test-token');
});

test('XUI API supports server-side admin credentials on an allowed remote HTTPS host', async () => {
  const calls = [];
  const api = createXuiApi({
    baseUrl: 'https://xui.example.com:8443/private-path',
    allowedHosts: 'xui.example.com',
    username: 'admin',
    password: 'secret',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith('/private-path/login')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Set-Cookie': '3x-ui=remote-session; Path=/; HttpOnly' }
        });
      }
      return new Response(JSON.stringify({ success: true, obj: [{ id: 8 }] }), { status: 200 });
    }
  });

  assert.deepEqual(await api.listInbounds(), [{ id: 8 }]);
  assert.equal(calls[0].url, 'https://xui.example.com:8443/private-path/login');
  assert.equal(calls[1].options.headers.Cookie, '3x-ui=remote-session');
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

test('XUI API logs in with admin credentials and reuses the server-side session cookie', async () => {
  const calls = [];
  const api = createXuiApi({
    baseUrl: 'http://127.0.0.1:2053/private-path',
    username: 'admin',
    password: 'secret',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith('/private-path/login')) {
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.equal(String(options.body), 'username=admin&password=secret');
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Set-Cookie': '3x-ui=session-value; Path=/; HttpOnly' }
        });
      }
      return new Response(JSON.stringify({ success: true, obj: [{ id: 8 }] }), { status: 200 });
    }
  });

  assert.equal(api.isConfigured, true);
  assert.deepEqual(await api.listInbounds(), [{ id: 8 }]);
  assert.deepEqual(await api.listInbounds(), [{ id: 8 }]);
  assert.equal(calls.filter((call) => call.url.endsWith('/private-path/login')).length, 1);
  assert.equal(calls[1].options.headers.Cookie, '3x-ui=session-value');
  assert.equal(calls[2].options.headers.Cookie, '3x-ui=session-value');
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

test('XUI API reads clients and traffic from the inbound list endpoint', async () => {
  const api = createXuiApi({
    baseUrl: 'http://localhost:2053/',
    token: 'test-token',
    fetchImpl: async (url) => {
      assert.equal(String(url), 'http://localhost:2053/panel/api/inbounds/list');
      return new Response(JSON.stringify({
        success: true,
        obj: [{
          id: 12,
          protocol: 'vless',
          settings: JSON.stringify({
            clients: [{ email: 'client@example.test', id: 'client-uuid', totalGB: 5000, enable: true }]
          }),
          clientStats: [{
            email: 'client@example.test',
            uuid: 'client-uuid',
            enable: true,
            total: 5000,
            up: 100,
            down: 200
          }]
        }]
      }), { status: 200 });
    }
  });

  assert.deepEqual(await api.listClients(), [{
    email: 'client@example.test',
    id: 'client-uuid',
    totalGB: 5000,
    enable: true,
    uuid: 'client-uuid',
    inboundId: 12,
    protocol: 'vless',
    expiryTime: 0,
    traffic: { up: 100, down: 200 }
  }]);
});

test('XUI API does not turn missing traffic statistics into zero counters', async () => {
  const api = createXuiApi({
    baseUrl: 'http://localhost:2053/',
    token: 'test-token',
    fetchImpl: async () => new Response(JSON.stringify({
      success: true,
      obj: [{
        id: 12,
        protocol: 'vless',
        settings: JSON.stringify({
          clients: [{ email: 'client@example.test', id: 'client-uuid', totalGB: 5000, enable: true }]
        }),
        clientStats: []
      }]
    }), { status: 200 })
  });

  const [client] = await api.listClients();
  assert.equal(client.traffic, null);
});

test('XUI API reads online clients from the inbound onlines endpoint', async () => {
  let captured;
  const api = createXuiApi({
    baseUrl: 'https://xui.example.com:8443/private-path',
    allowedHosts: 'xui.example.com',
    username: 'admin',
    password: 'secret',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      if (String(url).endsWith('/private-path/login')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Set-Cookie': '3x-ui=session; Path=/; HttpOnly' }
        });
      }
      return new Response(JSON.stringify({
        success: true,
        obj: ['Client@Example.test', 'client@example.test', '']
      }), { status: 200 });
    }
  });

  assert.deepEqual(await api.listOnlineClients(), ['client@example.test']);
  assert.equal(captured.url, 'https://xui.example.com:8443/private-path/panel/api/inbounds/onlines');
  assert.equal(captured.options.method, 'POST');
  assert.equal(captured.options.headers.Cookie, '3x-ui=session');
});

test('XUI API creates clients through the native inbound endpoint', async () => {
  let captured;
  const api = createXuiApi({
    baseUrl: 'http://localhost:2053/base',
    token: 'test-token',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      return new Response(JSON.stringify({ success: true, obj: null }), { status: 200 });
    }
  });
  const client = { email: 'client@example.test', id: 'client-uuid', enable: true };

  await api.createClient({ client, inboundIds: [12] });

  assert.equal(captured.url, 'http://localhost:2053/base/panel/api/inbounds/addClient');
  assert.deepEqual(JSON.parse(captured.options.body), {
    id: 12,
    settings: JSON.stringify({ clients: [client] })
  });
  await assert.rejects(api.createClient({ client, inboundIds: [12, 13] }), /un seul inbound/);
});

test('XUI API updates and deletes clients through their inbound-specific endpoints', async () => {
  const calls = [];
  const inbound = {
    id: 12,
    protocol: 'vless',
    settings: JSON.stringify({
      clients: [{ email: 'client@example.test', id: 'client-uuid', enable: true }]
    })
  };
  const api = createXuiApi({
    baseUrl: 'http://localhost:2053/',
    token: 'test-token',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith('/inbounds/get/12')) {
        return new Response(JSON.stringify({ success: true, obj: inbound }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, obj: null }), { status: 200 });
    }
  });

  await api.updateClient('client@example.test', [12], { enable: false });
  await api.deleteClient('client@example.test', [12]);

  const update = calls.find((call) => call.url.endsWith('/inbounds/updateClient/client-uuid'));
  assert.deepEqual(JSON.parse(update.options.body), {
    id: 12,
    settings: JSON.stringify({
      clients: [{ email: 'client@example.test', id: 'client-uuid', enable: false }]
    })
  });
  assert.ok(calls.some((call) => call.url.endsWith('/inbounds/12/delClient/client-uuid')));
});
