function createSqliteBackup(Database) {
  function checkDatabase(databasePath) {
    const db = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      const result = db.pragma('quick_check', { simple: true });
      if (result !== 'ok') throw new Error(`SQLite quick_check: ${result}`);
    } finally {
      db.close();
    }
  }

  async function backupDatabase(sourcePath, destinationPath) {
    const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
    try {
      await source.backup(destinationPath);
    } finally {
      source.close();
    }
    checkDatabase(destinationPath);
  }

  return { backupDatabase, checkDatabase };
}

async function main(args) {
  const { backupDatabase, checkDatabase } = createSqliteBackup(require('better-sqlite3'));
  if (args[0] === 'check' && args.length === 2) {
    checkDatabase(args[1]);
    return;
  }
  if (args[0] === 'backup' && args.length === 3) {
    await backupDatabase(args[1], args[2]);
    return;
  }
  throw new Error('Usage: sqlite-backup.js check <database> | backup <source> <destination>');
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  createSqliteBackup
};
