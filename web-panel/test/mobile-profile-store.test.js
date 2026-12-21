const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const mobileProfileStore = require('../lib/mobileProfileStore');
const storageKey = crypto.randomBytes(32).toString('base64');
const profile = {
  appVersion: 22,
  Engine: 'ssh',
  CoreConfig: '',
  ConfigValidityDate: 0,
  ConnectionMode: 'MODO_HTTP',
  isHTTPDirect: false,
  isPayloadAfterTLS: false,
  isLockConfig: true,
  isLockAppSettings: true,
  isEnableUdp: false,
  UDPAddr: '',
  isEnableDNS: false,
  DNS1: '',
  DNS2: '',
  ConfigMsg: '',
  onlyMobileData: false,
  TLSVersion: 'auto',
  CurrentPayload: 'GET / HTTP/1.1[crlf][crlf]',
  ServerSSH: 'vpn.example.test:80',
  ServerProxy: '',
  ServerSNI: '',
  LockEditLogin: true,
  ConfigAuthData: ''
};

function encryptLegacyTemplate(template) {
  const key = Buffer.from(storageKey, 'base64');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('TFLOW-MOBILE-PROFILE-V1', 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(template), 'utf8')),
    cipher.final()
  ]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  });
}

test('mobile profile template is encrypted at rest and decrypts with its key', () => {
  const encrypted = mobileProfileStore.encryptTemplate(profile, storageKey);
  assert.equal(encrypted.includes('vpn.example.test'), false);
  assert.deepEqual(mobileProfileStore.decryptTemplate(encrypted, storageKey), profile);
});

test('mobile profiles are stored per engine and legacy profiles remain available for their engine', () => {
  const dbPath = require.resolve('../db/database');
  const originalDatabase = require.cache[dbPath];
  const config = require('../config');
  const originalStorageKey = config.MOBILE_PROFILE_STORAGE_KEY;
  const settings = new Map();
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prepare: () => ({
        get: (key) => settings.has(key) ? { value: settings.get(key) } : null,
        run: (key, value) => settings.set(key, value)
      })
    }
  };
  config.MOBILE_PROFILE_STORAGE_KEY = storageKey;
  try {
    mobileProfileStore.saveTemplate(profile);
    assert.deepEqual(mobileProfileStore.getTemplate('ssh'), profile);
    assert.equal(settings.has('mobile_profile_ssh_v1'), true);
    assert.equal(settings.get('mobile_profile_ssh_v1').includes('vpn.example.test'), false);

    const legacyEnvelope = encryptLegacyTemplate(profile);
    settings.set('mobile_profile_v1', legacyEnvelope);
    assert.deepEqual(mobileProfileStore.getTemplate('ssh'), profile);
    assert.equal(mobileProfileStore.getTemplate('xray'), null);
  } finally {
    config.MOBILE_PROFILE_STORAGE_KEY = originalStorageKey;
    delete require.cache[dbPath];
    if (originalDatabase) require.cache[dbPath] = originalDatabase;
  }
});

test('V2Ray profile slots are stored independently and do not fall back to the same template', () => {
  const dbPath = require.resolve('../db/database');
  const originalDatabase = require.cache[dbPath];
  const config = require('../config');
  const originalStorageKey = config.MOBILE_PROFILE_STORAGE_KEY;
  const settings = new Map();
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prepare: () => ({
        get: (key) => settings.has(key) ? { value: settings.get(key) } : null,
        run: (key, value) => settings.set(key, value)
      })
    }
  };
  config.MOBILE_PROFILE_STORAGE_KEY = storageKey;
  try {
    const makeV2ray = (host) => mobileProfileStore.createTemplateFromForm({
      Engine: 'v2ray',
      CoreConfig: JSON.stringify({
        outbounds: [{
          protocol: 'vless',
          settings: { vnext: [{ address: host, port: 443, users: [{ id: 'template-id' }] }] }
        }]
      })
    });
    const first = makeV2ray('one.example.test');
    const second = makeV2ray('two.example.test');
    mobileProfileStore.saveTemplate(first, 'v2ray1');
    mobileProfileStore.saveTemplate(second, 'v2ray2');

    assert.deepEqual(mobileProfileStore.getTemplate('v2ray1'), first);
    assert.deepEqual(mobileProfileStore.getTemplate('v2ray2'), second);
    assert.equal(mobileProfileStore.getTemplate('v2ray3'), null);
    assert.equal(settings.has('mobile_profile_v2ray2_v1'), true);
  } finally {
    config.MOBILE_PROFILE_STORAGE_KEY = originalStorageKey;
    delete require.cache[dbPath];
    if (originalDatabase) require.cache[dbPath] = originalDatabase;
  }
});

test('numbered Xray and V2Ray profiles use independent slots for each XUI panel', () => {
  const dbPath = require.resolve('../db/database');
  const originalDatabase = require.cache[dbPath];
  const config = require('../config');
  const originalStorageKey = config.MOBILE_PROFILE_STORAGE_KEY;
  const settings = new Map();
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prepare: () => ({
        get: (key) => settings.has(key) ? { value: settings.get(key) } : null,
        run: (key, value) => settings.set(key, value)
      })
    }
  };
  config.MOBILE_PROFILE_STORAGE_KEY = storageKey;
  try {
    const makeProfile = (engine, host) => mobileProfileStore.createTemplateFromForm({
      Engine: engine,
      CoreConfig: JSON.stringify({
        outbounds: [{
          protocol: 'vless',
          settings: { vnext: [{ address: host, port: 443, users: [{ id: 'template-id' }] }] }
        }]
      })
    });
    const xray = makeProfile('xray', 'xray-two.example.test');
    const v2ray = makeProfile('v2ray', 'v2ray-two.example.test');
    mobileProfileStore.saveTemplate(xray, 'xray2');
    mobileProfileStore.saveTemplate(v2ray, 'v2ray2');

    assert.deepEqual(mobileProfileStore.getTemplate('xray2'), xray);
    assert.deepEqual(mobileProfileStore.getTemplate('v2ray2'), v2ray);
    assert.equal(settings.has('mobile_profile_xray2_v1'), true);
    assert.equal(settings.has('mobile_profile_v2ray2_v1'), true);
    const accountUuid = '72e392eb-c454-4b14-bb53-bdba943d94f7';
    const xrayConfig = JSON.parse(mobileProfileStore.getBoundXuiProfileConfig('xray2', accountUuid));
    const v2rayConfig = JSON.parse(mobileProfileStore.getBoundXuiProfileConfig('v2ray2', accountUuid));
    assert.equal(xrayConfig.outbounds[0].settings.vnext[0].address, 'xray-two.example.test');
    assert.equal(xrayConfig.outbounds[0].settings.vnext[0].users[0].id, accountUuid);
    assert.equal(v2rayConfig.outbounds[0].settings.vnext[0].address, 'v2ray-two.example.test');
    assert.equal(v2rayConfig.outbounds[0].settings.vnext[0].users[0].id, accountUuid);
    const uri = 'vless://__ID__@firebaseremoteconfig.googleapis.com:443?path=%2Ftflow&security=tls&encryption=none&insecure=1&host=satishaistudio.cloud.run&type=ws&allowInsecure=1&sni=ws.batch.com#play-cs3pow46';
    const uriTemplate = mobileProfileStore.createTemplateFromForm({ Engine: 'v2ray', CoreConfig: uri });
    mobileProfileStore.saveTemplate(uriTemplate, 'v2ray2');
    assert.equal(
      mobileProfileStore.getBoundXuiProfileConfig('v2ray2', accountUuid),
      uri.replace('__ID__', accountUuid)
    );
  } finally {
    config.MOBILE_PROFILE_STORAGE_KEY = originalStorageKey;
    delete require.cache[dbPath];
    if (originalDatabase) require.cache[dbPath] = originalDatabase;
  }
});

test('mobile profile form builds the complete app template without shared credentials', () => {
  const template = mobileProfileStore.createTemplateFromForm({
    ServerSSH: 'ssh.example.test:443',
    ConnectionMode: 'MODO_HTTPS',
    CurrentPayload: 'GET / HTTP/1.1[crlf][crlf]',
    ServerProxy: 'proxy.example.test:8080',
    ServerSNI: 'sni.example.test',
    isPayloadAfterTLS: 'on',
    isLockConfig: 'on',
    isLockAppSettings: 'on',
    LockEditLogin: 'on',
    TLSVersion: 'TLSv1.2'
  });

  assert.equal(template.appVersion, 22);
  assert.equal(template.ServerSSH, 'ssh.example.test:443');
  assert.equal(template.ConnectionMode, 'MODO_HTTPS');
  assert.equal(template.CurrentPayload, 'GET / HTTP/1.1[crlf][crlf]');
  assert.equal(template.ServerProxy, 'proxy.example.test:8080');
  assert.equal(template.ServerSNI, 'sni.example.test');
  assert.equal(template.isPayloadAfterTLS, true);
  assert.equal(template.ConfigAuthData, '');
  assert.equal(template.Engine, 'ssh');
});

test('mobile profile form accepts a valid Xray or V2Ray configuration without an SSH host', () => {
  const template = mobileProfileStore.createTemplateFromForm({
    Engine: 'v2ray',
    CoreConfig: '{"outbounds":[{"protocol":"vless","settings":{"vnext":[{"address":"example.test","port":443,"users":[{"id":"__ID__"}]}]}}]}'
  });
  assert.equal(template.Engine, 'v2ray');
  assert.equal(template.ServerSSH, '');
  assert.equal(JSON.parse(template.CoreConfig).outbounds[0].protocol, 'vless');
});

test('mobile V2Ray profile converts the supplied VLESS WebSocket URI and binds the account UUID', () => {
  const uri = 'vless://__ID__@static.com:443?path=%2Fsatishwpawar&security=tls&encryption=none&insecure=0&host=satishwp-890776603489.europe-west1.run.app&fp=chrome&type=ws&allowInsecure=0&sni=static.com#237';
  const template = mobileProfileStore.createTemplateFromForm({
    Engine: 'v2ray',
    CoreConfig: uri
  });
  assert.equal(template.CoreConfig, uri);

  const config = JSON.parse(mobileProfileStore.bindXuiClientUuid(
    template.CoreConfig,
    '72e392eb-c454-4b14-bb53-bdba943d94f7'
  ));
  const outbound = config.outbounds[0];
  assert.equal(outbound.protocol, 'vless');
  assert.equal(outbound.settings.vnext[0].address, 'static.com');
  assert.equal(outbound.settings.vnext[0].port, 443);
  assert.equal(outbound.settings.vnext[0].users[0].id, '72e392eb-c454-4b14-bb53-bdba943d94f7');
  assert.equal(outbound.streamSettings.network, 'ws');
  assert.equal(outbound.streamSettings.wsSettings.path, '/satishwpawar');
  assert.equal(outbound.streamSettings.wsSettings.headers.Host, 'satishwp-890776603489.europe-west1.run.app');
  assert.equal(outbound.streamSettings.tlsSettings.serverName, 'static.com');
  assert.equal(outbound.streamSettings.tlsSettings.fingerprint, 'chrome');
  assert.equal(outbound.streamSettings.tlsSettings.allowInsecure, false);
});

test('mobile VLESS profile uses the UUID of its linked XUI client', () => {
  const config = JSON.stringify({
    outbounds: [{
      protocol: 'vless',
      settings: { vnext: [{ users: [{ id: '__ID__' }, { id: 'existing-id' }] }] }
    }]
  });
  const bound = JSON.parse(mobileProfileStore.bindXuiClientUuid(
    config,
    '72e392eb-c454-4b14-bb53-bdba943d94f7'
  ));
  assert.deepEqual(bound.outbounds[0].settings.vnext[0].users.map((user) => user.id), [
    '72e392eb-c454-4b14-bb53-bdba943d94f7',
    '72e392eb-c454-4b14-bb53-bdba943d94f7'
  ]);
});

test('mobile core profiles require a VLESS user ID and a valid XUI UUID', () => {
  assert.throws(() => mobileProfileStore.createTemplateFromForm({
    Engine: 'xray',
    CoreConfig: '{"outbounds":[{"protocol":"freedom","settings":{}}]}'
  }), /utilisateur VLESS/);
  assert.throws(() => mobileProfileStore.bindXuiClientUuid(
    '{"outbounds":[{"protocol":"vless","settings":{"vnext":[{"users":[{"id":"x"}]}]}}]}',
    'not-a-uuid'
  ), /UUID client valide/);
});

test('mobile profile form rejects an empty SSH server', () => {
  assert.throws(() => mobileProfileStore.createTemplateFromForm({}), /ServerSSH ne peut pas être vide/);
});

test('legacy SSH templates default the engine and core config, while invalid core JSON is rejected', () => {
  const legacy = { ...profile };
  delete legacy.Engine;
  delete legacy.CoreConfig;
  const migrated = mobileProfileStore.decryptTemplate(encryptLegacyTemplate(legacy), storageKey);
  assert.equal(migrated.Engine, 'ssh');
  assert.equal(migrated.CoreConfig, '');
  assert.throws(() => mobileProfileStore.createTemplateFromForm({
    Engine: 'xray',
    CoreConfig: '{invalid'
  }), /CoreConfig doit être un JSON valide/);
});

test('mobile profile tampering and missing storage keys fail explicitly', () => {
  const encrypted = JSON.parse(mobileProfileStore.encryptTemplate(profile, storageKey));
  encrypted.ciphertext = Buffer.alloc(20, 1).toString('base64');
  assert.throws(() => mobileProfileStore.decryptTemplate(JSON.stringify(encrypted), storageKey));
  assert.throws(() => mobileProfileStore.encryptTemplate(profile, ''), /not configured/);
});
