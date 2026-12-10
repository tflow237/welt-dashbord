const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const config = require('../config');
const system = require('../lib/system');

test('SSH usage counters are read as exact byte integers and malformed values are rejected', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tflow-usage-test-'));
  const previousDirectory = config.BANDWIDTH_DIR;
  config.BANDWIDTH_DIR = directory;
  t.after(() => {
    config.BANDWIDTH_DIR = previousDirectory;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  assert.equal(system.readSshUsageBytes('client01'), 0);

  fs.writeFileSync(path.join(directory, 'client01.usage'), '1073741824\n');
  assert.equal(system.readSshUsageBytes('client01'), 1073741824);

  fs.writeFileSync(path.join(directory, 'client01.usage'), '107garbage');
  assert.throws(() => system.readSshUsageBytes('client01'), /compteur de trafic SSH invalide/i);
});

test('bandwidth sample timestamp is absent until the monitor writes a valid epoch', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tflow-sample-test-'));
  const previousDirectory = config.BANDWIDTH_DIR;
  config.BANDWIDTH_DIR = directory;
  t.after(() => {
    config.BANDWIDTH_DIR = previousDirectory;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  assert.equal(system.getBandwidthSampleTimestamp(), null);
  fs.writeFileSync(path.join(directory, '.last-scan'), '1796918400\n');
  assert.equal(system.getBandwidthSampleTimestamp(), 1796918400);

  fs.writeFileSync(path.join(directory, '.last-scan'), 'not-an-epoch');
  assert.throws(() => system.getBandwidthSampleTimestamp(), /horodatage.*invalide/i);
});

test('resetting an SSH usage counter replaces the file with a complete zero value', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tflow-reset-usage-test-'));
  const previousPaths = {
    dbDir: config.DB_DIR,
    bandwidthDir: config.BANDWIDTH_DIR,
    usersDb: config.SSH_USERS_DB
  };
  config.DB_DIR = directory;
  config.BANDWIDTH_DIR = path.join(directory, 'bandwidth');
  config.SSH_USERS_DB = path.join(directory, 'users.db');
  t.after(() => {
    config.DB_DIR = previousPaths.dbDir;
    config.BANDWIDTH_DIR = previousPaths.bandwidthDir;
    config.SSH_USERS_DB = previousPaths.usersDb;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  fs.mkdirSync(config.BANDWIDTH_DIR, { recursive: true });
  fs.writeFileSync(path.join(config.BANDWIDTH_DIR, 'client01.usage'), '1073741824\n');
  system.resetSshUsage('client01');
  assert.equal(fs.readFileSync(path.join(config.BANDWIDTH_DIR, 'client01.usage'), 'utf8'), '0\n');
});
