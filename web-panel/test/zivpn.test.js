const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('ZiVPN mutations reject inactive duplicates and roll back when restart fails', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tflow-zivpn-test-'));
  const configFile = path.join(directory, 'config.json');
  const metaFile = path.join(directory, 'passwords_meta.json');
  const configModulePath = require.resolve('../config');
  const zivpnModulePath = require.resolve('../lib/zivpn');
  const previousConfigModule = require.cache[configModulePath];
  const previousExecFileSync = childProcess.execFileSync;
  let failNextRestart = false;

  fs.writeFileSync(configFile, JSON.stringify({ auth: { mode: 'passwords', config: [] } }));
  fs.writeFileSync(metaFile, '{}');
  require.cache[configModulePath] = {
    id: configModulePath,
    filename: configModulePath,
    loaded: true,
    exports: {
      ZIVPN_DIR: directory,
      ZIVPN_CONFIG_FILE: configFile,
      ZIVPN_META_FILE: metaFile
    }
  };
  childProcess.execFileSync = () => {
    if (failNextRestart) {
      failNextRestart = false;
      throw new Error('simulated restart failure');
    }
  };
  delete require.cache[zivpnModulePath];

  t.after(() => {
    childProcess.execFileSync = previousExecFileSync;
    delete require.cache[zivpnModulePath];
    if (previousConfigModule) require.cache[configModulePath] = previousConfigModule;
    else delete require.cache[configModulePath];
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const zivpn = require('../lib/zivpn');
  const readConfig = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const readMeta = () => JSON.parse(fs.readFileSync(metaFile, 'utf8'));

  zivpn.addPassword('alpha', { expires: 'never', quotaGb: 1 });
  zivpn.lockPassword('alpha');
  assert.throws(() => zivpn.addPassword('alpha'), /existe déjà/);
  zivpn.unlockPassword('alpha');
  zivpn.renamePassword('alpha', 'beta');
  assert.deepEqual(readConfig().auth.config, ['beta']);
  assert.ok(readMeta().beta);

  failNextRestart = true;
  assert.throws(() => zivpn.addPassword('gamma'), /simulated restart failure/);
  assert.deepEqual(readConfig().auth.config, ['beta']);
  assert.equal(Object.hasOwn(readMeta(), 'gamma'), false);

  zivpn.removePassword('beta');
  assert.deepEqual(readConfig().auth.config, []);
  assert.equal(Object.hasOwn(readMeta(), 'beta'), false);
});
