const test = require('node:test');
const assert = require('node:assert/strict');
const { createSqliteBackup } = require('../deploy/sqlite-backup');

test('SQLite backup uses the online backup API and validates the snapshot', async () => {
  const calls = [];
  class FakeDatabase {
    constructor(databasePath, options) {
      this.databasePath = databasePath;
      calls.push({ operation: 'open', databasePath, options });
    }

    backup(destinationPath) {
      calls.push({ operation: 'backup', sourcePath: this.databasePath, destinationPath });
      return Promise.resolve();
    }

    pragma(name, options) {
      calls.push({ operation: 'pragma', databasePath: this.databasePath, name, options });
      return 'ok';
    }

    close() {
      calls.push({ operation: 'close', databasePath: this.databasePath });
    }
  }

  const { backupDatabase } = createSqliteBackup(FakeDatabase);
  await backupDatabase('source.sqlite3', 'snapshot.sqlite3');

  assert.ok(calls.some((call) => call.operation === 'backup' &&
    call.sourcePath === 'source.sqlite3' && call.destinationPath === 'snapshot.sqlite3'));
  assert.ok(calls.some((call) => call.operation === 'pragma' &&
    call.databasePath === 'snapshot.sqlite3' && call.name === 'quick_check'));
  assert.equal(calls.filter((call) => call.operation === 'close').length, 2);
});

test('SQLite backup validation rejects an integrity-check failure', async () => {
  class CorruptDatabase {
    constructor() {}
    backup() { return Promise.resolve(); }
    pragma() { return 'database disk image is malformed'; }
    close() {}
  }

  const { checkDatabase, backupDatabase } = createSqliteBackup(CorruptDatabase);
  assert.throws(() => checkDatabase('corrupt.sqlite3'), /quick_check/);
  await assert.rejects(backupDatabase('source.sqlite3', 'corrupt.sqlite3'), /quick_check/);
});
