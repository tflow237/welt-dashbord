const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const config = require('../config');

const db = new Database(config.PANEL_DB_FILE);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS resellers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  data_quota_gb REAL,               -- NULL = unlimited
  max_users INTEGER NOT NULL DEFAULT 10,
  protocols TEXT NOT NULL DEFAULT '[]', -- JSON array of allowed protocol keys
  allowed_inbound_ids_json TEXT NOT NULL DEFAULT '[]',
  xui_panel_id TEXT NOT NULL DEFAULT 'default',
  mobile_profiles_json TEXT NOT NULL DEFAULT '[]',
  password_setup_required INTEGER NOT NULL DEFAULT 0,
  expiry_date TEXT,                 -- NULL = never expires
  status TEXT NOT NULL DEFAULT 'active', -- active | locked_manual | locked_expired
  consumed_quota_gb REAL NOT NULL DEFAULT 0, -- permanently-counted quota from deleted clients
  created_at TEXT DEFAULT (datetime('now')),
  notes TEXT
);

CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reseller_id INTEGER NOT NULL REFERENCES resellers(id) ON DELETE CASCADE,
  type TEXT NOT NULL,               -- 'ssh' | 'zivpn'
  identifier TEXT NOT NULL,         -- username for ssh, password for zivpn
  protocols TEXT NOT NULL DEFAULT '[]', -- JSON array subset of reseller.protocols (which tunnel types this client may use)
  max_connections INTEGER DEFAULT 1,
  quota_gb REAL,                    -- NULL = unlimited
  expiry_date TEXT,                 -- NULL = never
  mobile_id_hash TEXT,              -- SHA-256 of the app's per-installation ID
  mobile_public_key TEXT,           -- RSA public key used to encrypt app responses
  usage_share_token_hash TEXT,      -- SHA-256 of the private read-only usage-link token
  usage_share_token_encrypted TEXT, -- AES-GCM encrypted token for repeated copying
  status TEXT NOT NULL DEFAULT 'active', -- active | locked_manual | locked_expired | locked_reseller
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS mobile_free_data_devices (
  installation_id_hash TEXT PRIMARY KEY,
  mobile_public_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS xui_inbound_mobile_profiles (
  panel_id TEXT NOT NULL,
  inbound_id INTEGER NOT NULL,
  profile_slot TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (panel_id, inbound_id, profile_slot)
);

CREATE INDEX IF NOT EXISTS idx_clients_reseller ON clients(reseller_id);
`);

const inboundMobileProfilesSchema = db.prepare(`
  SELECT sql FROM sqlite_master
  WHERE type = 'table' AND name = 'xui_inbound_mobile_profiles'
`).get();
const inboundMobileProfilePrimaryKey = db.prepare(
  'PRAGMA table_info(xui_inbound_mobile_profiles)'
).all()
  .filter((column) => column.pk > 0)
  .sort((left, right) => left.pk - right.pk)
  .map((column) => column.name);
if (inboundMobileProfilesSchema && (
  inboundMobileProfilesSchema.sql.includes('CHECK (profile_slot IN')
  || inboundMobileProfilePrimaryKey.join(',') !== 'panel_id,inbound_id,profile_slot'
)) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE xui_inbound_mobile_profiles_migration (
        panel_id TEXT NOT NULL,
        inbound_id INTEGER NOT NULL,
        profile_slot TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (panel_id, inbound_id, profile_slot)
      )
    `);
    db.exec(`
      INSERT INTO xui_inbound_mobile_profiles_migration (panel_id, inbound_id, profile_slot, updated_at)
      SELECT panel_id, inbound_id, profile_slot, updated_at
      FROM xui_inbound_mobile_profiles
    `);
    db.exec('DROP TABLE xui_inbound_mobile_profiles');
    db.exec('ALTER TABLE xui_inbound_mobile_profiles_migration RENAME TO xui_inbound_mobile_profiles');
  })();
}

try {
  db.exec("ALTER TABLE resellers ADD COLUMN allowed_inbound_ids_json TEXT NOT NULL DEFAULT '[]'");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec("ALTER TABLE resellers ADD COLUMN xui_panel_id TEXT NOT NULL DEFAULT 'default'");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec("ALTER TABLE resellers ADD COLUMN mobile_profiles_json TEXT NOT NULL DEFAULT '[]'");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE resellers ADD COLUMN password_setup_required INTEGER NOT NULL DEFAULT 0');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

// Migration: older databases were created before this column existed. SQLite has no
// "ADD COLUMN IF NOT EXISTS", so we just try and ignore the error when it's already there.
try {
  db.exec('ALTER TABLE clients ADD COLUMN usage_at_deletion_gb REAL');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE clients ADD COLUMN mobile_id_hash TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE clients ADD COLUMN mobile_public_key TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE clients ADD COLUMN usage_share_token_hash TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE clients ADD COLUMN usage_share_token_encrypted TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_mobile_id_hash
ON clients(mobile_id_hash)
WHERE mobile_id_hash IS NOT NULL AND deleted = 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_usage_share_token_hash
ON clients(usage_share_token_hash)
WHERE usage_share_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS panel_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

const mobileProfileMigrationKey = 'mobile_profile_permissions_migration_v1';
if (!db.prepare('SELECT 1 FROM panel_settings WHERE key = ?').get(mobileProfileMigrationKey)) {
  const resellers = db.prepare("SELECT id, protocols FROM resellers WHERE mobile_profiles_json = '[]'").all();
  const updateProfiles = db.prepare('UPDATE resellers SET mobile_profiles_json = ? WHERE id = ?');
  const migrateMobileProfilePermissions = db.transaction(() => {
    for (const reseller of resellers) {
      const protocols = JSON.parse(reseller.protocols || '[]');
      const profiles = [];
      if (protocols.some((protocol) => protocol.startsWith('ssh') || protocol === 'slowdns')) profiles.push('ssh');
      if (protocols.includes('xui')) profiles.push('xray');
      updateProfiles.run(JSON.stringify(profiles), reseller.id);
    }
    db.prepare('INSERT INTO panel_settings (key, value) VALUES (?, ?)').run(mobileProfileMigrationKey, 'complete');
  });
  migrateMobileProfilePermissions();
}

// quota_reset_offset_gb lets an admin "reset the reseller's displayed consumed total to 0"
// as a pure display action (like zeroing an odometer trip counter) WITHOUT touching any
// client's own live usage or the historical consumed_quota_gb banked from deleted/reset
// clients. See lib/quota.js getResellerStats() for how it's subtracted back out.
try {
  db.exec('ALTER TABLE resellers ADD COLUMN quota_reset_offset_gb REAL DEFAULT 0');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

db.exec(`

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_type TEXT NOT NULL,     -- 'admin' | 'reseller' | 'system'
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,         -- short machine-friendly code
  message TEXT NOT NULL,        -- human-readable description
  reseller_id INTEGER,          -- for scoping "my activity" views, NULL for admin-only actions
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_reseller ON audit_log(reseller_id);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS xui_clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reseller_id INTEGER NOT NULL REFERENCES resellers(id),
  panel_id TEXT NOT NULL DEFAULT 'default',
  email TEXT NOT NULL COLLATE NOCASE,
  inbound_ids_json TEXT NOT NULL,
  quota_gb REAL,
  expiry_date TEXT,
  usage_gb REAL NOT NULL DEFAULT 0,
  last_up_bytes INTEGER NOT NULL DEFAULT 0,
  last_down_bytes INTEGER NOT NULL DEFAULT 0,
  mobile_id_hash TEXT,
  mobile_public_key TEXT,
  mobile_engine TEXT NOT NULL DEFAULT 'xray',
  usage_share_token_hash TEXT,
  usage_share_token_encrypted TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  deleted_at TEXT
);

`);

db.exec(`
CREATE TABLE IF NOT EXISTS reseller_bot_settings (
  reseller_id INTEGER PRIMARY KEY REFERENCES resellers(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  bot_token TEXT NOT NULL DEFAULT '',
  admin_chat_ids TEXT NOT NULL DEFAULT '',
  telegram_api_server TEXT NOT NULL DEFAULT 'https://api.telegram.org',
  language TEXT NOT NULL DEFAULT 'fr',
  api_enabled INTEGER NOT NULL DEFAULT 0,
  api_key TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);
`);

try {
  db.exec("ALTER TABLE xui_clients ADD COLUMN panel_id TEXT NOT NULL DEFAULT 'default'");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE xui_clients ADD COLUMN usage_share_token_hash TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE xui_clients ADD COLUMN usage_share_token_encrypted TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

db.exec(`
DROP INDEX IF EXISTS idx_xui_clients_active_email;
CREATE UNIQUE INDEX IF NOT EXISTS idx_xui_clients_active_email_panel
ON xui_clients(panel_id, email COLLATE NOCASE)
WHERE deleted = 0;

CREATE INDEX IF NOT EXISTS idx_xui_clients_reseller
ON xui_clients(reseller_id, deleted);

CREATE UNIQUE INDEX IF NOT EXISTS idx_xui_clients_usage_share_token_hash
ON xui_clients(usage_share_token_hash)
WHERE usage_share_token_hash IS NOT NULL;
`);

try {
  db.exec('ALTER TABLE xui_clients ADD COLUMN mobile_id_hash TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec('ALTER TABLE xui_clients ADD COLUMN mobile_public_key TEXT');
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

try {
  db.exec("ALTER TABLE xui_clients ADD COLUMN mobile_engine TEXT NOT NULL DEFAULT 'xray'");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) throw e;
}

db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_xui_clients_mobile_id_hash
ON xui_clients(mobile_id_hash)
WHERE mobile_id_hash IS NOT NULL AND deleted = 0;
`);

// Bootstrap a default admin account on first run only.
const adminCount = db.prepare('SELECT COUNT(*) AS c FROM admins').get().c;
if (adminCount === 0) {
  const defaultUser = String(process.env.DEFAULT_ADMIN_USER || '').trim();
  const defaultPass = String(process.env.DEFAULT_ADMIN_PASS || '');
  if (!defaultUser || !defaultPass) {
    throw new Error('DEFAULT_ADMIN_USER and DEFAULT_ADMIN_PASS are required when bootstrapping the first admin.');
  }
  const hash = bcrypt.hashSync(defaultPass, 10);
  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(defaultUser, hash);
  console.log('TFLOW: initial admin account created. Credentials are not printed to logs.');
}

module.exports = db;
