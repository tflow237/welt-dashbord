const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const script = fs.readFileSync(path.join(__dirname, '../public/js/xui.js'), 'utf8');

test('copy VLESS ID fetches the account UUID and copies it', async () => {
  let domReady;
  let clickHandler;
  const button = {
    dataset: {
      clientId: '42',
      copyLabel: 'Copier l’identifiant VLESS',
      copiedLabel: 'Identifiant copié',
      errorLabel: 'Impossible de copier'
    },
    textContent: 'Copier l’identifiant VLESS',
    disabled: false,
    attributes: new Map(),
    addEventListener(name, handler) {
      if (name === 'click') clickHandler = handler;
    },
    setAttribute(name, value) {
      this.attributes.set(name, value);
    },
    removeAttribute(name) {
      this.attributes.delete(name);
    }
  };
  const document = {
    body: { appendChild() {} },
    createElement() { return null; },
    execCommand() { return true; },
    addEventListener(name, handler) {
      if (name === 'DOMContentLoaded') domReady = handler;
    },
    querySelectorAll(selector) {
      return selector === '[data-copy-vless-id]' ? [button] : [];
    }
  };
  let copied;
  const context = {
    document,
    window: {
      isSecureContext: true,
      setTimeout() {}
    },
    navigator: {
      clipboard: {
        async writeText(value) { copied = value; }
      }
    },
    fetch: async (url, options) => {
      assert.equal(url, '/reseller/xui/clients/42/vless-id');
      assert.equal(options.credentials, 'same-origin');
      return { ok: true, async json() { return { uuid: '12345678-1234-1234-1234-123456789abc' }; } };
    }
  };

  vm.runInNewContext(script, context, { filename: 'xui.js' });
  domReady();
  await clickHandler();

  assert.equal(copied, '12345678-1234-1234-1234-123456789abc');
  assert.equal(button.textContent, 'Identifiant copié');
  assert.equal(button.disabled, false);
});
