const db = require('../db/database');

const PROFILE_SLOTS = ['xray', 'v2ray1', 'v2ray2', 'v2ray3'];
const PROFILE_SLOT_SET = new Set(PROFILE_SLOTS);
const PANEL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function normalizeProfileSlot(value) {
  if (value == null || value === '') return null;
  const slot = String(value).trim().toLowerCase();
  if (!PROFILE_SLOT_SET.has(slot)) {
    throw new Error('Choisis un profil mobile XRAY, V2RAY1, V2RAY2 ou V2RAY3.');
  }
  return slot;
}

function normalizeProfileSlots(value) {
  const slots = (Array.isArray(value) ? value : [value])
    .map(normalizeProfileSlot)
    .filter(Boolean);
  if (new Set(slots).size !== slots.length) {
    throw new Error('Les deux profils mobiles d’un inbound doivent être différents.');
  }
  if (slots.length > 2) {
    throw new Error('Un inbound peut recevoir au maximum deux profils mobiles.');
  }
  return PROFILE_SLOTS.filter((slot) => slots.includes(slot));
}

function validatePanelAndInbound(panelId, inboundId) {
  if (typeof panelId !== 'string' || !PANEL_ID_PATTERN.test(panelId)) {
    throw new Error('Identifiant de panel XUI invalide.');
  }
  const id = Number(inboundId);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error('Identifiant d’inbound XUI invalide.');
  }
  return id;
}

function listForPanel(panelId) {
  if (typeof panelId !== 'string' || !PANEL_ID_PATTERN.test(panelId)) {
    throw new Error('Identifiant de panel XUI invalide.');
  }
  const rows = db.prepare(`
    SELECT inbound_id, profile_slot
    FROM xui_inbound_mobile_profiles
    WHERE panel_id = ?
  `).all(panelId);
  const profilesByInbound = {};
  for (const row of rows) {
    const inboundId = String(row.inbound_id);
    if (!profilesByInbound[inboundId]) profilesByInbound[inboundId] = [];
    profilesByInbound[inboundId].push(row.profile_slot);
  }
  for (const profileSlots of Object.values(profilesByInbound)) {
    profileSlots.sort((left, right) => PROFILE_SLOTS.indexOf(left) - PROFILE_SLOTS.indexOf(right));
  }
  return profilesByInbound;
}

function getSlotsForAccount(account) {
  let inboundIds;
  try {
    inboundIds = JSON.parse(account.inbound_ids_json || '[]');
  } catch {
    throw new Error('La liste des inbounds du compte XUI est invalide.');
  }
  if (!Array.isArray(inboundIds)) {
    throw new Error('La liste des inbounds du compte XUI est invalide.');
  }
  const ids = [...new Set(inboundIds.map(Number))];
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('La liste des inbounds du compte XUI est invalide.');
  }
  if (!ids.length) return [];

  const panelId = String(account.panel_id || 'default');
  if (!PANEL_ID_PATTERN.test(panelId)) throw new Error('Identifiant de panel XUI invalide.');
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT inbound_id, profile_slot
    FROM xui_inbound_mobile_profiles
    WHERE panel_id = ? AND inbound_id IN (${placeholders})
  `).all(panelId, ...ids);
  const slotsByInbound = new Map(ids.map((id) => [id, new Set()]));
  for (const row of rows) {
    const slots = slotsByInbound.get(Number(row.inbound_id));
    if (slots && PROFILE_SLOT_SET.has(row.profile_slot)) slots.add(row.profile_slot);
  }
  const configuredInboundSlots = ids
    .map((id) => slotsByInbound.get(id))
    .filter((slots) => slots.size > 0);
  if (!configuredInboundSlots.length) return [];

  const commonSlots = PROFILE_SLOTS.filter((slot) =>
    configuredInboundSlots.every((slots) => slots.has(slot))
  );
  if (!commonSlots.length) {
    throw new Error('Les inbounds de ce compte n’ont pas de profil mobile commun; attribue au moins un même profil à ses inbounds.');
  }
  return commonSlots;
}

function getSlotForAccount(account, engine) {
  const slots = getSlotsForAccount(account);
  if (engine == null) return slots[0] || null;
  const normalizedEngine = String(engine).trim().toLowerCase();
  if (!['xray', 'v2ray'].includes(normalizedEngine)) return null;
  return slots.find((slot) => (slot === 'xray' ? 'xray' : 'v2ray') === normalizedEngine) || null;
}

function setForInbound(panelId, inboundId, value) {
  const id = validatePanelAndInbound(panelId, inboundId);
  const profileSlots = normalizeProfileSlots(value);
  const clear = db.prepare(`
    DELETE FROM xui_inbound_mobile_profiles
    WHERE panel_id = ? AND inbound_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO xui_inbound_mobile_profiles (panel_id, inbound_id, profile_slot)
    VALUES (?, ?, ?)
    ON CONFLICT(panel_id, inbound_id, profile_slot) DO UPDATE SET
      updated_at = datetime('now')
  `);
  db.transaction(() => {
    clear.run(panelId, id);
    for (const profileSlot of profileSlots) insert.run(panelId, id, profileSlot);
  })();
  return profileSlots;
}

module.exports = {
  listForPanel,
  getSlotsForAccount,
  getSlotForAccount,
  setForInbound,
  normalizeProfileSlot,
  normalizeProfileSlots
};
