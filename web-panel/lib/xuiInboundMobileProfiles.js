const db = require('../db/database');

const PROFILE_SLOTS = new Set(['xray', 'v2ray1', 'v2ray2', 'v2ray3']);
const PANEL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function normalizeProfileSlot(value) {
  if (value == null || value === '') return null;
  const slot = String(value).trim().toLowerCase();
  if (!PROFILE_SLOTS.has(slot)) {
    throw new Error('Choisis un profil mobile XRAY, V2RAY1, V2RAY2 ou V2RAY3.');
  }
  return slot;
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
  return Object.fromEntries(rows.map((row) => [String(row.inbound_id), row.profile_slot]));
}

function getSlotForAccount(account) {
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
  if (!ids.length) return null;

  const panelId = String(account.panel_id || 'default');
  if (!PANEL_ID_PATTERN.test(panelId)) throw new Error('Identifiant de panel XUI invalide.');
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT inbound_id, profile_slot
    FROM xui_inbound_mobile_profiles
    WHERE panel_id = ? AND inbound_id IN (${placeholders})
  `).all(panelId, ...ids);
  const slots = [...new Set(rows.map((row) => row.profile_slot))];
  if (slots.length > 1) {
    throw new Error('Les inbounds de ce compte utilisent des profils mobiles différents; attribue le même profil à ses inbounds.');
  }
  return slots[0] || null;
}

function setForInbound(panelId, inboundId, value) {
  const id = validatePanelAndInbound(panelId, inboundId);
  const profileSlot = normalizeProfileSlot(value);
  if (!profileSlot) {
    db.prepare(`
      DELETE FROM xui_inbound_mobile_profiles
      WHERE panel_id = ? AND inbound_id = ?
    `).run(panelId, id);
    return null;
  }

  db.prepare(`
    INSERT INTO xui_inbound_mobile_profiles (panel_id, inbound_id, profile_slot)
    VALUES (?, ?, ?)
    ON CONFLICT(panel_id, inbound_id) DO UPDATE SET
      profile_slot = excluded.profile_slot,
      updated_at = datetime('now')
  `).run(panelId, id, profileSlot);
  return profileSlot;
}

module.exports = {
  listForPanel,
  getSlotForAccount,
  setForInbound,
  normalizeProfileSlot
};
