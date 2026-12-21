const assert = require('node:assert/strict');
const test = require('node:test');
const { createXuiPanels, readPanelConfigs } = require('../lib/xuiPanels');

test('multiple panel configs preserve isolated APIs without exposing credentials', () => {
  const config = {
    XUI_PANELS_JSON: JSON.stringify([
      {
        id: 'default',
        name: 'Main',
        url: 'https://main.example.test/base',
        allowedHosts: ['main.example.test'],
        username: 'admin',
        password: 'main-secret'
      },
      {
        id: 'panel2',
        name: 'Secondary',
        url: 'https://second.example.test/base',
        allowedHosts: ['second.example.test'],
        token: 'second-secret'
      }
    ])
  };
  const apiConfigs = [];
  const registry = createXuiPanels(config, (apiConfig) => {
    apiConfigs.push(apiConfig);
    return {
      isConfigured: true,
      getConfigurationError: () => null,
      panelNumber: apiConfigs.length
    };
  });

  assert.equal(registry.getApi('default').panelNumber, 2);
  assert.equal(registry.getApi('panel2').panelNumber, 3);
  assert.deepEqual(registry.listPanels(), [
    { id: 'default', name: 'Main', profileIndex: 1, configured: true, error: null },
    { id: 'panel2', name: 'Secondary', profileIndex: 2, configured: true, error: null }
  ]);
  assert.equal(JSON.stringify(registry.listPanels()).includes('secret'), false);
  assert.equal(apiConfigs[1].password, 'main-secret');
  assert.equal(apiConfigs[2].token, 'second-secret');
  assert.throws(() => registry.getApi('missing'), /n’est pas déclaré/);
});

test('stored numbered XUI panels get stable mobile profile indexes', () => {
  const config = { XUI_PANELS_JSON: '' };
  const registry = createXuiPanels(config, () => ({
    isConfigured: true,
    getConfigurationError: () => null
  }), () => [
    { id: 'xui10', name: 'Ten', url: 'https://ten.example.test' },
    { id: 'default', name: 'Main', url: 'https://main.example.test' },
    { id: 'xui2', name: 'Two', url: 'https://two.example.test' }
  ]);
  assert.deepEqual(registry.listPanels().map(({ id, profileIndex }) => [id, profileIndex]), [
    ['default', 1],
    ['xui2', 2],
    ['xui10', 3]
  ]);
});

test('panel config rejects duplicate IDs and invalid JSON explicitly', () => {
  const duplicate = {
    XUI_PANELS_JSON: JSON.stringify([
      { id: 'same', name: 'One', url: 'http://127.0.0.1:2053/base' },
      { id: 'same', name: 'Two', url: 'http://127.0.0.1:2054/base' }
    ])
  };
  assert.throws(() => readPanelConfigs(duplicate), /déclaré plusieurs fois/);

  const invalid = createXuiPanels({ XUI_PANELS_JSON: '{invalid' });
  assert.match(invalid.getConfigurationError(), /tableau JSON valide/);
  assert.deepEqual(invalid.listPanels(), []);
});

test('web-saved default settings override only the matching environment panel and reload live APIs', () => {
  const config = {
    XUI_PANELS_JSON: JSON.stringify([
      {
        id: 'default',
        name: 'Main',
        url: 'https://main.example.test/base',
        allowedHosts: ['main.example.test'],
        token: 'environment-token'
      },
      {
        id: 'panel2',
        name: 'Secondary',
        url: 'https://second.example.test/base',
        allowedHosts: ['second.example.test'],
        token: 'secondary-token'
      }
    ])
  };
  const apiConfigs = [];
  let stored = {
    id: 'default',
    name: 'Main',
    url: 'https://updated.example.test/base',
    allowedHosts: ['updated.example.test'],
    token: 'web-token',
    username: '',
    password: '',
    tlsServerName: ''
  };
  const registry = createXuiPanels(config, (apiConfig) => {
    apiConfigs.push(apiConfig);
    return {
      isConfigured: true,
      getConfigurationError: () => null,
      instance: apiConfigs.length
    };
  }, () => stored);

  assert.equal(registry.getPanelConfig('default').url, stored.url);
  assert.equal(registry.getPanelConfig('panel2').url, 'https://second.example.test/base');
  assert.equal(registry.getApi('default').instance, 2);
  stored = { ...stored, token: 'rotated-web-token' };
  registry.reload();
  assert.equal(registry.getApi('default').instance, 4);
  assert.equal(apiConfigs[3].token, 'rotated-web-token');
  assert.equal(apiConfigs[4].token, 'secondary-token');
});

test('web-saved secondary panel is added without replacing the existing default panel', () => {
  const config = {
    XUI_PANELS_JSON: JSON.stringify([{
      id: 'default',
      name: 'Main',
      url: 'https://main.example.test/base',
      allowedHosts: ['main.example.test'],
      token: 'main-token'
    }])
  };
  const saved = [{
    id: 'panel2',
    name: 'Gabon',
    url: 'https://gabon.example.test/base',
    allowedHosts: ['gabon.example.test'],
    token: 'gabon-token'
  }];
  const registry = createXuiPanels(config, (apiConfig) => ({
    isConfigured: true,
    getConfigurationError: () => null,
    url: apiConfig.baseUrl
  }), () => saved);

  assert.deepEqual(registry.listPanels().map(({ id, name }) => ({ id, name })), [
    { id: 'default', name: 'Main' },
    { id: 'panel2', name: 'Gabon' }
  ]);
  assert.equal(registry.getPanelConfig('default').token, 'main-token');
  assert.equal(registry.getPanelConfig('panel2').token, 'gabon-token');
});
