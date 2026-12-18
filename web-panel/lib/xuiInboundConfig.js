const MAX_CONFIG_LENGTH = 256 * 1024;
const READ_ONLY_FIELDS = [
  'userId',
  'snapshotRevision',
  'clientStats',
  'up',
  'down',
  'fallbackParent',
  'originNodeGuid'
];

function parseNestedObject(value, fieldName) {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error(`Le champ "${fieldName}" doit contenir un JSON valide.`);
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Le champ "${fieldName}" doit être un objet JSON.`);
  }
  return value;
}

function normalizeOptionalObject(inbound, fieldName) {
  if (inbound[fieldName] !== undefined && inbound[fieldName] !== null) {
    inbound[fieldName] = parseNestedObject(inbound[fieldName], fieldName);
  }
}

function removeReadOnlyFields(inbound) {
  for (const field of READ_ONLY_FIELDS) delete inbound[field];
  return inbound;
}

function parseInboundJson(raw, id) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_CONFIG_LENGTH) {
    throw new Error('La configuration JSON est vide ou dépasse 256 Ko.');
  }

  let inbound;
  try {
    inbound = JSON.parse(raw);
  } catch {
    throw new Error('La configuration inbound doit être un JSON valide.');
  }
  if (!inbound || typeof inbound !== 'object' || Array.isArray(inbound)) {
    throw new Error('La configuration inbound doit être un objet JSON.');
  }

  removeReadOnlyFields(inbound);
  if (typeof inbound.protocol !== 'string' || !inbound.protocol.trim()) {
    throw new Error('Le protocole de l’inbound est obligatoire.');
  }
  if (!Number.isInteger(inbound.port) || inbound.port < 1 || inbound.port > 65535) {
    throw new Error('Le port de l’inbound doit être un entier entre 1 et 65535.');
  }
  if (inbound.enable !== undefined && typeof inbound.enable !== 'boolean') {
    throw new Error('Le champ "enable" doit être vrai ou faux.');
  }

  for (const fieldName of ['settings', 'streamSettings', 'sniffing']) {
    normalizeOptionalObject(inbound, fieldName);
  }
  if (id != null) inbound.id = id;
  return inbound;
}

function stripInboundStats(inbound) {
  const config = removeReadOnlyFields({ ...inbound });
  if (config.settings != null) {
    try {
      config.settings = { ...parseNestedObject(config.settings, 'settings') };
      delete config.settings.clients;
    } catch {
      // Keep invalid stored settings visible so the admin can repair them.
    }
  }
  return config;
}

function preserveExistingClients(nextInbound, existingInbound) {
  const existingSettings = existingInbound.settings == null
    ? null
    : parseNestedObject(existingInbound.settings, 'settings');
  if (!existingSettings || !Array.isArray(existingSettings.clients)) return nextInbound;

  const nextSettings = nextInbound.settings == null
    ? existingSettings
    : parseNestedObject(nextInbound.settings, 'settings');
  nextInbound.settings = {
    ...nextSettings,
    clients: existingSettings.clients
  };
  return nextInbound;
}

module.exports = {
  parseInboundJson,
  stripInboundStats,
  preserveExistingClients
};
