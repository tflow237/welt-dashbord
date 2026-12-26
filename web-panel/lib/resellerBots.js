const db = require('../db/database');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const clientsLib = require('./clients');
const xuiAccounts = require('./xuiAccounts');
const usageShare = require('./usageShare');

const polls = new Map();

function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const parts = address.split('.').map(Number);
    return parts[0] === 10
      || parts[0] === 127
      || (parts[0] === 169 && parts[1] === 254)
      || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168)
      || parts[0] === 0
      || (parts[0] >= 224);
  }
  const normalized = address.toLowerCase();
  return normalized === '::1'
    || normalized.startsWith('fe80:')
    || normalized.startsWith('fc')
    || normalized.startsWith('fd');
}

async function validateApiServer(input) {
  const raw = String(input || 'https://api.telegram.org').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Serveur API Telegram invalide.');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Serveur API Telegram invalide.');
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
    throw new Error('Le serveur API personnalisé doit utiliser HTTPS.');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    // Telegram Bot API custom bases can include a path; trailing slashes are normalized.
  }
  if (url.hostname === 'localhost') throw new Error('Les adresses locales ne sont pas autorisées.');
  const addresses = net.isIP(url.hostname)
    ? [url.hostname]
    : await dns.lookup(url.hostname, { all: true }).then((rows) => rows.map((row) => row.address));
  if (!addresses.length || addresses.some(isPrivateAddress)) {
    throw new Error('Le serveur API ne doit pas résoudre vers une adresse locale ou privée.');
  }
  return url.toString().replace(/\/+$/, '');
}

function settings(resellerId) {
  let row = db.prepare('SELECT * FROM reseller_bot_settings WHERE reseller_id = ?').get(resellerId);
  if (!row) {
    db.prepare('INSERT INTO reseller_bot_settings (reseller_id) VALUES (?)').run(resellerId);
    row = db.prepare('SELECT * FROM reseller_bot_settings WHERE reseller_id = ?').get(resellerId);
  }
  return row;
}

function apiBase(row) {
  return String(row.telegram_api_server || 'https://api.telegram.org').trim().replace(/\/+$/, '');
}

function botUrl(row, method) {
  return `${apiBase(row)}/bot${encodeURIComponent(row.bot_token)}/${encodeURIComponent(method)}`;
}

async function telegram(row, method, body) {
  const response = await fetch(botUrl(row, method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'manual'
  });
  if (response.status >= 300 && response.status < 400) throw new Error('Telegram API redirected request blocked');
  if (!response.ok) throw new Error(`Telegram API ${response.status}`);
  const payload = await response.json();
  if (!payload.ok) throw new Error(payload.description || 'Telegram API error');
  return payload.result;
}

function allowedChats(row) {
  return new Set(String(row.admin_chat_ids || '').split(',').map((value) => value.trim()).filter(Boolean));
}

function ownsChat(row, chatId) {
  const chats = allowedChats(row);
  return chats.size > 0 && chats.has(String(chatId));
}

function ownAccounts(resellerId) {
  const ssh = db.prepare(
    'SELECT id, type, identifier, status, quota_gb, expiry_date FROM clients WHERE reseller_id = ? AND deleted = 0'
  ).all(resellerId).map((row) => ({ ...row, source: 'SSH' }));
  const xui = db.prepare(
    'SELECT id, email AS identifier, status, quota_gb, expiry_date FROM xui_clients WHERE reseller_id = ? AND deleted = 0'
  ).all(resellerId).map((row) => ({ ...row, source: '3X-UI' }));
  return [...ssh, ...xui];
}

function formatAccounts(resellerId) {
  const reseller = db.prepare('SELECT max_users FROM resellers WHERE id = ?').get(resellerId);
  const accounts = ownAccounts(resellerId);
  if (accounts.length === 0) return 'Aucun compte assigné.';
  const lines = accounts.slice(0, 50).map((account) =>
    `• ${account.source} ${account.identifier} — ${account.status || 'active'}`
  );
  if (accounts.length > 50) lines.push(`… ${accounts.length - 50} autres`);
  return `Comptes (${accounts.length}/${reseller ? reseller.max_users : '?'})\n${lines.join('\n')}`;
}

async function sendToChat(row, chatId, text) {
  await telegram(row, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
}

async function sendMenu(row, chatId) {
  await telegram(row, 'sendMessage', {
    chat_id: chatId,
    text: 'Menu TFLOW — choisissez une action.',
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Mes comptes', callback_data: 'rb:accounts' }, { text: 'Créer', callback_data: 'rb:create' }],
        [{ text: 'Aide / commandes', callback_data: 'rb:help' }, { text: 'Statut', callback_data: 'rb:status' }]
      ]
    }
  });
}

async function handleUpdate(row, update) {
  if (update.callback_query) {
    await handleCallback(row, update.callback_query);
    return;
  }
  const message = update.message || update.edited_message;
  if (!message || !message.text) return;
  const chatId = message.chat && message.chat.id;
  if (!ownsChat(row, chatId)) return;
  const text = message.text.trim();
  const [commandToken, ...args] = text.split(/\s+/);
  const command = commandToken.split('@')[0].toLowerCase();
  if (command === '/start' || command === '/help') {
    await sendMenu(row, chatId);
  } else if (command === '/status') {
    await sendToChat(row, chatId, 'Bot actif.');
  } else if (command === '/id') {
    await sendToChat(row, chatId, `Chat ID: ${chatId}`);
  } else if (command === '/accounts') {
    await sendToChat(row, chatId, formatAccounts(row.reseller_id));
  } else if (command === '/usage') {
    await sendToChat(row, chatId, formatAccounts(row.reseller_id));
  } else if (command === '/create') {
    await handleCreate(row, chatId, args);
  } else if (command === '/edit') {
    await handleEdit(row, chatId, args);
  } else if (command === '/lock' || command === '/unlock') {
    await handleToggle(row, chatId, args, command === '/unlock');
  } else if (command === '/delete') {
    await handleDelete(row, chatId, args);
  } else if (command === '/reset') {
    await handleReset(row, chatId, args);
  } else if (command === '/password') {
    await handlePassword(row, chatId, args);
  } else if (command === '/usage-link' || command === '/revoke-link') {
    await handleUsageLink(row, chatId, args, command === '/usage-link');
  }
}

async function answerCallback(row, callback, text) {
  await telegram(row, 'answerCallbackQuery', { callback_query_id: callback.id, text, show_alert: false });
}

async function handleCallback(row, callback) {
  const chatId = callback.message && callback.message.chat && callback.message.chat.id;
  if (!ownsChat(row, chatId)) {
    await answerCallback(row, callback, 'Ce chat n’est pas autorisé.');
    return;
  }
  const data = String(callback.data || '');
  try {
    if (data === 'rb:accounts') {
      const accounts = ownAccounts(row.reseller_id);
      if (!accounts.length) {
        await sendToChat(row, chatId, 'Aucun compte assigné.');
      } else {
        const keyboard = accounts.slice(0, 30).map((account) => {
          const type = account.source === '3X-UI' ? 'xui' : String(account.type || '').toLowerCase();
          return [{ text: `${account.source} — ${account.identifier}`, callback_data: `rb:acc:${type}:${account.id}` }];
        });
        await telegram(row, 'sendMessage', {
          chat_id: chatId,
          text: `Comptes disponibles (${accounts.length}).`,
          reply_markup: { inline_keyboard: keyboard }
        });
      }
    } else if (data.startsWith('rb:acc:')) {
      const [, , type, id] = data.split(':');
      const account = ownAccount(row.reseller_id, type, id);
      if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
      const identifier = account.identifier || account.email;
      const locked = String(account.status || '').startsWith('locked');
      await telegram(row, 'sendMessage', {
        chat_id: chatId,
        text: `${type.toUpperCase()} — ${identifier}\nStatut: ${account.status || 'active'}`,
        reply_markup: {
          inline_keyboard: [
            [{ text: locked ? 'Déverrouiller' : 'Verrouiller', callback_data: `rb:a:${type}:${id}:${locked ? 'unlock' : 'lock'}` }],
            [{ text: 'Lien d’usage', callback_data: `rb:a:${type}:${id}:link` }],
            [{ text: 'Supprimer', callback_data: `rb:a:${type}:${id}:delask` }]
          ]
        }
      });
    } else if (data.startsWith('rb:a:')) {
      const [, , type, id, action] = data.split(':');
      const account = ownAccount(row.reseller_id, type, id);
      if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
      if (action === 'lock' || action === 'unlock') {
        await handleToggle(row, chatId, [type, id], action === 'unlock');
      } else if (action === 'delask') {
        await telegram(row, 'sendMessage', {
          chat_id: chatId,
          text: `Confirmer la suppression de ${account.identifier || account.email} ?`,
          reply_markup: { inline_keyboard: [
            [{ text: 'Oui, supprimer', callback_data: `rb:a:${type}:${id}:delconfirm` }],
            [{ text: 'Annuler', callback_data: `rb:accounts` }]
          ] }
        });
      } else if (action === 'delconfirm') {
        await handleDelete(row, chatId, [type, id]);
      } else if (action === 'link') {
        await handleUsageLink(row, chatId, [type, id], true);
      } else {
        throw new Error('Action non reconnue.');
      }
    } else if (data === 'rb:status') {
      await sendToChat(row, chatId, 'Bot actif.');
    } else if (data === 'rb:help') {
      await sendToChat(row, chatId, 'Commandes disponibles: /start, /accounts, /usage, /create, /edit, /lock, /unlock, /delete, /reset, /password.');
    } else if (data === 'rb:create') {
      await telegram(row, 'sendMessage', {
        chat_id: chatId,
        text: 'Choisissez le type de compte, puis utilisez la commande correspondante pour une création sûre.',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'SSH', callback_data: 'rb:create:ssh' }, { text: 'ZiVPN', callback_data: 'rb:create:zivpn' }, { text: 'XUI', callback_data: 'rb:create:xui' }]
          ]
        }
      });
    } else if (data.startsWith('rb:create:')) {
      const type = data.split(':')[2];
      const help = type === 'xui'
        ? '/create xui name=NOM inbound=ID [quota=GB] [expiry=YYYY-MM-DD] [engine=xray|v2ray]'
        : type === 'zivpn'
          ? '/create zivpn password=MDP [quota=GB] [expiry=YYYY-MM-DD]'
          : '/create ssh identifier=NOM password=MDP [quota=GB] [expiry=YYYY-MM-DD] [connections=N] [protocol=ssh_ws]';
      await sendToChat(row, chatId, help);
    } else {
      await sendToChat(row, chatId, 'Action non reconnue.');
    }
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
  await answerCallback(row, callback, 'OK');
}

function parseOptions(args) {
  const options = {};
  for (const arg of args) {
    const index = arg.indexOf('=');
    if (index > 0) options[arg.slice(0, index).toLowerCase()] = arg.slice(index + 1);
  }
  return options;
}

function requireResellerActive(resellerId) {
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(resellerId);
  if (!reseller) throw new Error('Revendeur introuvable.');
  if (reseller.status !== 'active') throw new Error('Le compte revendeur est verrouillé.');
  return reseller;
}

function quotaOption(options) {
  if (!options.quota || options.quota.toLowerCase() === 'unlimited') return null;
  if (!/^\d+(?:[.,]\d+)?$/.test(options.quota)) throw new Error('Quota invalide.');
  return String(options.quota).replace(',', '.');
}

function expiryOption(options) {
  if (!options.expiry || options.expiry.toLowerCase() === 'never') return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.expiry)) throw new Error('Format expiry attendu: YYYY-MM-DD.');
  return options.expiry;
}

function ownAccount(resellerId, type, id) {
  if (type === 'ssh' || type === 'zivpn') {
    return db.prepare('SELECT * FROM clients WHERE id = ? AND reseller_id = ? AND deleted = 0').get(id, resellerId);
  }
  if (type === 'xui') {
    return db.prepare('SELECT * FROM xui_clients WHERE id = ? AND reseller_id = ? AND deleted = 0').get(id, resellerId);
  }
  throw new Error('Type invalide.');
}

async function handleCreate(row, chatId, args) {
  try {
    requireResellerActive(row.reseller_id);
    const type = String(args.shift() || '').toLowerCase();
    const options = parseOptions(args);
    if (type === 'ssh' || type === 'zivpn') {
      const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(row.reseller_id);
      const allowed = JSON.parse(reseller.protocols || '[]');
      const protocol = String(options.protocol || (type === 'zivpn' ? 'zivpn' : allowed.find((p) => p.startsWith('ssh_')) || 'ssh_ws'));
      if (!allowed.includes(protocol)) throw new Error(`Protocole non autorisé: ${protocol}`);
      const input = {
        type,
        protocols: [protocol],
        quotaGb: quotaOption(options),
        expiryDate: expiryOption(options),
        maxConnections: type === 'ssh' ? (parseInt(options.connections || '1', 10) || 1) : undefined
      };
      if (type === 'ssh') {
        input.username = options.identifier;
        input.password = options.password || '';
        if (!input.username) throw new Error('identifier=<nom> requis.');
      } else {
        input.password = options.password || '';
      }
      const result = clientsLib.createClient(row.reseller_id, input, { type: 'reseller', name: `telegram:${row.reseller_id}` });
      await sendToChat(row, chatId, `Compte ${type.toUpperCase()} créé (#${result.id}).\nIdentifiant: ${result.identifier}${result.password ? `\nMot de passe: ${result.password}` : ''}`);
    } else if (type === 'xui') {
      if (!options.name || !options.inbound) throw new Error('name=<nom> inbound=<id> requis.');
      const allowedProfiles = xuiAccounts.getAllowedMobileProfiles(db.prepare('SELECT * FROM resellers WHERE id = ?').get(row.reseller_id));
      const engine = String(options.engine || allowedProfiles.find((p) => p === 'xray' || p === 'v2ray') || 'xray');
      const account = await xuiAccounts.createClient(row.reseller_id, {
        name: options.name,
        quotaGb: quotaOption(options),
        expiryDate: expiryOption(options),
        inboundIds: [Number(options.inbound)],
        mobileEngine: engine
      }, { type: 'reseller', name: `telegram:${row.reseller_id}` });
      await sendToChat(row, chatId, `Compte XUI créé (#${account.id}).\nNom: ${account.email}`);
    } else {
      throw new Error('Type attendu: ssh, zivpn ou xui.');
    }
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function handleEdit(row, chatId, args) {
  try {
    const type = String(args.shift() || '').toLowerCase();
    const id = String(args.shift() || '');
    const account = ownAccount(row.reseller_id, type, id);
    if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
    const options = parseOptions(args);
    if (type === 'ssh' || type === 'zivpn') {
      clientsLib.editClient(account.id, {
        quotaGb: options.quota === undefined ? account.quota_gb : (options.quota.toLowerCase() === 'unlimited' ? '' : options.quota),
        expiryDate: options.expiry === undefined ? (account.expiry_date || '') : expiryOption(options),
        maxConnections: options.connections === undefined ? account.max_connections : options.connections
      }, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    } else if (type === 'xui') {
      await xuiAccounts.editClient(account.id, row.reseller_id, {
        quotaGb: options.quota === undefined ? account.quota_gb : (options.quota.toLowerCase() === 'unlimited' ? '' : options.quota),
        expiryDate: options.expiry === undefined ? (account.expiry_date || '') : expiryOption(options),
        mobileEngine: options.engine || account.mobile_engine
      }, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    }
    await sendToChat(row, chatId, `Compte ${type.toUpperCase()} #${id} modifié.`);
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function handleToggle(row, chatId, args, unlock) {
  try {
    const type = String(args.shift() || '').toLowerCase();
    const id = String(args.shift() || '');
    const account = ownAccount(row.reseller_id, type, id);
    if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
    if (type === 'xui') {
      await xuiAccounts.setClientEnabled(account.id, row.reseller_id, unlock, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    } else if (unlock) {
      clientsLib.unlockClient(account.id, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    } else {
      clientsLib.lockClient(account.id, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    }
    await sendToChat(row, chatId, `Compte ${type.toUpperCase()} #${id} ${unlock ? 'déverrouillé' : 'verrouillé'}.`);
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function handleDelete(row, chatId, args) {
  try {
    const type = String(args.shift() || '').toLowerCase();
    const id = String(args.shift() || '');
    const account = ownAccount(row.reseller_id, type, id);
    if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
    if (type === 'xui') await xuiAccounts.deleteClient(account.id, row.reseller_id, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    else clientsLib.deleteClient(account.id, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    await sendToChat(row, chatId, `Compte ${type.toUpperCase()} #${id} supprimé.`);
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function handleReset(row, chatId, args) {
  try {
    const type = String(args.shift() || '').toLowerCase();
    const id = String(args.shift() || '');
    const account = ownAccount(row.reseller_id, type, id);
    if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
    if (type !== 'ssh') throw new Error('La réinitialisation est disponible pour SSH.');
    clientsLib.resetClientUsage(account.id, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    await sendToChat(row, chatId, `Consommation SSH #${id} réinitialisée.`);
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function handlePassword(row, chatId, args) {
  try {
    const type = String(args.shift() || '').toLowerCase();
    const id = String(args.shift() || '');
    const password = args.join(' ');
    const account = ownAccount(row.reseller_id, type, id);
    if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
    if (type !== 'ssh' && type !== 'zivpn') throw new Error('Mot de passe disponible pour SSH ou ZiVPN.');
    const result = clientsLib.changeClientPassword(account.id, password, { type: 'reseller', name: `telegram:${row.reseller_id}` });
    await sendToChat(row, chatId, `Mot de passe mis à jour: ${result}`);
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function handleUsageLink(row, chatId, args, create) {
  try {
    const type = String(args.shift() || '').toLowerCase();
    const id = String(args.shift() || '');
    if (!['ssh', 'zivpn', 'xui'].includes(type)) throw new Error('Type attendu: ssh, zivpn ou xui.');
    const account = ownAccount(row.reseller_id, type, id);
    if (!account) throw new Error('Compte introuvable ou hors de votre périmètre.');
    if (type === 'xui') {
      if (create) {
        const token = usageShare.rotateForXuiClient(account.id);
        await sendToChat(row, chatId, `Jeton de consommation XUI: ${token}`);
      } else {
        usageShare.revokeForXuiClient(account.id);
        await sendToChat(row, chatId, 'Lien XUI révoqué.');
      }
    } else if (type === 'ssh' || type === 'zivpn') {
      if (create) {
        const token = usageShare.rotateForClient(account.id);
        await sendToChat(row, chatId, `Jeton de consommation ${type.toUpperCase()}: ${token}`);
      } else {
        usageShare.revokeForClient(account.id);
        await sendToChat(row, chatId, `Lien ${type.toUpperCase()} révoqué.`);
      }
    } else {
      throw new Error('Type attendu: ssh, zivpn ou xui.');
    }
  } catch (error) {
    await sendToChat(row, chatId, `Erreur: ${error.message}`);
  }
}

async function poll(row) {
  if (!row.enabled || !row.bot_token) return;
  const key = `reseller:${row.reseller_id}`;
  const state = polls.get(key) || { running: false, offset: 0 };
  polls.set(key, state);
  if (state.running) return;
  state.running = true;
  try {
    const updates = await telegram(row, 'getUpdates', {
      offset: state.offset ? state.offset + 1 : undefined,
      timeout: 1,
      allowed_updates: ['message', 'edited_message', 'callback_query']
    });
    for (const update of updates || []) {
      state.offset = Math.max(state.offset, Number(update.update_id) || 0);
      await handleUpdate(row, update);
    }
  } catch (error) {
    console.error(`Reseller bot ${row.reseller_id}:`, error.message);
  } finally {
    state.running = false;
  }
}

function stop(resellerId) {
  polls.delete(`reseller:${resellerId}`);
}

function startAll() {
  setInterval(() => {
    for (const row of db.prepare('SELECT * FROM reseller_bot_settings WHERE enabled = 1').all()) {
      poll(row).catch(() => {});
    }
  }, 2000).unref();
}

function generateApiKey() {
  return crypto.randomBytes(24).toString('hex');
}

function listAccounts(resellerId) {
  const reseller = db.prepare('SELECT * FROM resellers WHERE id = ?').get(resellerId);
  if (!reseller) return null;
  return {
    reseller: { id: reseller.id, username: reseller.username, max_users: reseller.max_users },
    accounts: ownAccounts(resellerId)
  };
}

module.exports = { settings, stop, startAll, generateApiKey, listAccounts, validateApiServer };
