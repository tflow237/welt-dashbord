const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const script = fs.readFileSync(path.join(__dirname, '../public/js/panel.js'), 'utf8');

test('panel initialization keeps client filters active and includes generated usage links in copied details', () => {
  const listeners = new Map();
  const token = 'a'.repeat(64);
  const input = { value: '' };
  const button = {
    dataset: {},
    addEventListener() {}
  };
  const copyInfo = { textContent: 'Compte de test' };
  const usageLink = {
    dataset: {
      token,
      clientId: '372',
      copyUsageLabel: 'Lien de consommation'
    },
    querySelector(selector) {
      if (selector === '[data-generated-usage-url]') return input;
      if (selector === '[data-copy-generated-usage-link]') return button;
      return null;
    }
  };
  const queriedSelectors = [];
  const document = {
    readyState: 'loading',
    documentElement: { lang: 'fr' },
    body: { appendChild() {} },
    querySelector(selector) {
      return selector === '[data-generated-usage-link]' ? usageLink : null;
    },
    querySelectorAll(selector) {
      queriedSelectors.push(selector);
      return [];
    },
    getElementById(id) {
      return id === 'copy-372' ? copyInfo : null;
    },
    addEventListener(name, callback) {
      listeners.set(name, callback);
    }
  };
  const context = {
    document,
    window: { location: { origin: 'https://panel.example.test' }, isSecureContext: false },
    navigator: {},
    console,
    setTimeout,
    clearTimeout,
    Intl,
    Date,
    Number,
    Math,
    Event
  };

  vm.runInNewContext(script, context, { filename: 'panel.js' });
  assert.doesNotThrow(() => listeners.get('DOMContentLoaded')());
  assert.ok(queriedSelectors.includes('[data-client-filters]'));
  assert.equal(input.value, `https://panel.example.test/c/#${token}`);
  assert.match(copyInfo.textContent, /Lien de consommation: https:\/\/panel\.example\.test\/c\/#/);
});
