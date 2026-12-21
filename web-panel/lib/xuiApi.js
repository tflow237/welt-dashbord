const https = require('node:https');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const TLS_SERVER_NAME_PATTERN = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/;

function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function normalizeAllowedHosts(value) {
  const hosts = Array.isArray(value) ? value : String(value || '').split(',');
  return new Set(hosts
    .map((host) => normalizeHostname(String(host).trim()))
    .filter(Boolean));
}

function createTlsFetch(serverName) {
  return (url, options = {}) => new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: options.method,
      headers: options.headers,
      servername: serverName,
      rejectUnauthorized: true,
      signal: options.signal
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const headers = response.headers;
        const setCookies = Array.isArray(headers['set-cookie'])
          ? headers['set-cookie']
          : headers['set-cookie'] ? [headers['set-cookie']] : [];
        resolve({
          status: response.statusCode,
          ok: response.statusCode >= 200 && response.statusCode < 300,
          headers: {
            get: (name) => {
              const value = headers[name.toLowerCase()];
              return Array.isArray(value) ? value.join(', ') : value || null;
            },
            getSetCookie: () => setCookies
          },
          text: async () => Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    request.on('error', reject);
    if (options.body !== undefined) request.write(String(options.body));
    request.end();
  });
}

function normalizeBaseUrl(value, allowedHosts = []) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('XUI_API_URL n’est pas configurée.');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('XUI_API_URL doit être une URL valide.');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('XUI_API_URL doit utiliser HTTP ou HTTPS.');
  }
  const hostname = normalizeHostname(url.hostname);
  const isLoopback = LOOPBACK_HOSTS.has(hostname);
  if (!isLoopback && url.protocol !== 'https:') {
    throw new Error('Une XUI_API_URL distante doit utiliser HTTPS.');
  }
  if (!isLoopback && !normalizeAllowedHosts(allowedHosts).has(hostname)) {
    throw new Error('L’hôte distant de XUI_API_URL doit être déclaré exactement dans XUI_API_ALLOWED_HOSTS.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('XUI_API_URL ne doit pas contenir d’identifiants, de paramètres ou de fragment.');
  }

  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return url;
}

function getInboundSettings(inbound) {
  let settings = inbound && inbound.settings;
  if (typeof settings === 'string') {
    try {
      settings = JSON.parse(settings);
    } catch {
      throw new Error(`Configuration JSON invalide pour l’inbound 3x-ui #${inbound.id}.`);
    }
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error(`Configuration manquante pour l’inbound 3x-ui #${inbound && inbound.id}.`);
  }
  return settings;
}

function getClientPrimaryKey(client, protocol) {
  if (protocol === 'trojan') return client.password;
  if (protocol === 'shadowsocks') return client.email;
  if (protocol === 'hysteria' || protocol === 'hysteria2') return client.auth;
  return client.id;
}

function createXuiApi({
  baseUrl,
  token,
  username,
  password,
  allowedHosts,
  tlsServerName,
  fetchImpl,
  timeoutMs = 8000
}) {
  let parsedBaseUrl = null;
  let configError = null;
  let sessionCookie = null;
  let loginPromise = null;
  if (baseUrl) {
    try {
      parsedBaseUrl = normalizeBaseUrl(baseUrl, allowedHosts);
    } catch (error) {
      configError = error;
    }
  }
  if (tlsServerName && !configError && (!TLS_SERVER_NAME_PATTERN.test(tlsServerName) || !parsedBaseUrl || parsedBaseUrl.protocol !== 'https:')) {
    configError = new Error('XUI_API_TLS_SERVER_NAME doit être un nom DNS valide et requiert une URL HTTPS.');
  }
  const requestFetch = fetchImpl || (tlsServerName ? createTlsFetch(tlsServerName) : globalThis.fetch);

  function getConfiguredAuth() {
    if (token) return { Authorization: `Bearer ${token}` };
    if (username && password) return null;
    throw new Error('Configure XUI_API_TOKEN ou XUI_API_USERNAME et XUI_API_PASSWORD dans le fichier .env.');
  }

  async function login() {
    const url = new URL('login', parsedBaseUrl);
    let response;
    try {
      response = await requestFetch(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({ username, password })
      });
    } catch (error) {
      if (error && error.name === 'TimeoutError') {
        throw new Error('Délai dépassé lors de la connexion à 3x-ui.');
      }
      throw new Error(`Connexion à 3x-ui impossible : ${error.message}`);
    }

    if (!response.ok) {
      throw new Error(`3x-ui a refusé la connexion (HTTP ${response.status}).`);
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`3x-ui a renvoyé une réponse de connexion invalide (HTTP ${response.status}).`);
      }
    }
    if (data && data.success === false) {
      throw new Error(`Connexion 3x-ui refusée : ${data.msg || 'identifiants invalides'}`);
    }

    const cookieHeaders = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
    const cookie = cookieHeaders
      .map((value) => value.split(';', 1)[0].trim())
      .filter(Boolean)
      .join('; ');
    if (!cookie) {
      throw new Error('3x-ui n’a pas renvoyé de cookie de session après la connexion.');
    }
    return cookie;
  }

  async function getSessionCookie() {
    if (sessionCookie) return sessionCookie;
    if (!loginPromise) {
      loginPromise = login().finally(() => {
        loginPromise = null;
      });
    }
    sessionCookie = await loginPromise;
    return sessionCookie;
  }

  async function request(method, path, body, retried = false) {
    if (configError) throw configError;
    if (!parsedBaseUrl) {
      throw new Error('Configure XUI_API_URL dans le fichier .env.');
    }
    const authHeaders = getConfiguredAuth();
    const headers = {
      Accept: 'application/json',
      ...(authHeaders || { Cookie: await getSessionCookie() }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    };

    const url = new URL(`panel/api/${path.replace(/^\/+/, '')}`, parsedBaseUrl);
    let response;
    try {
      response = await requestFetch(url, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch (error) {
      if (error && error.name === 'TimeoutError') {
        throw new Error('Délai dépassé lors de la connexion à 3x-ui.');
      }
      throw new Error(`Connexion à 3x-ui impossible : ${error.message}`);
    }

    if (!token && !retried && (response.status === 401 || response.status === 403 || response.status === 302)) {
      sessionCookie = null;
      return request(method, path, body, true);
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`3x-ui a renvoyé une réponse invalide (HTTP ${response.status}).`);
      }
    }

    if (!response.ok) {
      const message = data && typeof data.msg === 'string' ? data.msg : `HTTP ${response.status}`;
      throw new Error(`3x-ui a refusé la requête : ${message}`);
    }
    if (data && data.success === false) {
      throw new Error(`3x-ui : ${data.msg || 'opération refusée'}`);
    }
    return data && Object.prototype.hasOwnProperty.call(data, 'obj') ? data.obj : data;
  }

  async function listClients() {
    const inbounds = await request('GET', 'inbounds/list');
    if (!Array.isArray(inbounds)) throw new Error('Réponse 3x-ui invalide : liste des inbounds attendue.');

    return inbounds.flatMap((inbound) => {
      const settings = getInboundSettings(inbound);
      const clientStats = Array.isArray(inbound.clientStats) ? inbound.clientStats : [];
      const clients = Array.isArray(settings.clients) ? settings.clients : [];

      return clients.map((client) => {
        const stat = clientStats.find((item) =>
          typeof item.email === 'string' &&
          typeof client.email === 'string' &&
          item.email.toLowerCase() === client.email.toLowerCase()
        );
        const trafficUp = stat && stat.up != null ? Number(stat.up) : NaN;
        const trafficDown = stat && stat.down != null ? Number(stat.down) : NaN;
        const traffic = Number.isSafeInteger(trafficUp) && trafficUp >= 0
          && Number.isSafeInteger(trafficDown) && trafficDown >= 0
          ? { up: trafficUp, down: trafficDown }
          : null;
        return {
          ...client,
          id: client.id || (stat && stat.uuid) || '',
          uuid: (stat && stat.uuid) || client.id || '',
          inboundId: Number(inbound.id),
          protocol: String(inbound.protocol || '').toLowerCase(),
          enable: stat && typeof stat.enable === 'boolean' ? stat.enable : Boolean(client.enable),
          totalGB: client.totalGB ?? (stat && stat.total) ?? 0,
          expiryTime: client.expiryTime ?? (stat && stat.expiryTime) ?? 0,
          traffic
        };
      });
    });
  }

  async function listOnlineClients() {
    const emails = await request('POST', 'inbounds/onlines');
    if (!Array.isArray(emails) || emails.some((email) => typeof email !== 'string')) {
      throw new Error('Réponse 3x-ui invalide : liste des clients en ligne attendue.');
    }
    return [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
  }

  async function createClient({ client, inboundIds }) {
    const ids = [].concat(inboundIds || []).map(Number);
    if (ids.length !== 1 || !Number.isSafeInteger(ids[0]) || ids[0] < 1) {
      throw new Error('3x-ui v2.9.3 exige un seul inbound par compte client.');
    }
    return request('POST', 'inbounds/addClient', {
      id: ids[0],
      settings: JSON.stringify({ clients: [client] })
    });
  }

  async function updateClient(email, inboundIds, patch) {
    const ids = [].concat(inboundIds || []).map(Number);
    if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
      throw new Error('Inbound(s) invalide(s) pour la mise à jour du client 3x-ui.');
    }

    let updated = false;
    for (const id of ids) {
      const inbound = await request('GET', `inbounds/get/${encodeURIComponent(id)}`);
      const settings = getInboundSettings(inbound);
      const clients = Array.isArray(settings.clients) ? settings.clients : [];
      const client = clients.find((item) =>
        typeof item.email === 'string' && item.email.toLowerCase() === String(email).toLowerCase()
      );
      if (!client) continue;

      const clientId = getClientPrimaryKey(client, String(inbound.protocol || '').toLowerCase());
      if (typeof clientId !== 'string' || !clientId) {
        throw new Error(`Identifiant API absent pour le client 3x-ui "${email}".`);
      }
      await request('POST', `inbounds/updateClient/${encodeURIComponent(clientId)}`, {
        id: Number(inbound.id),
        settings: JSON.stringify({ clients: [{ ...client, ...patch }] })
      });
      updated = true;
    }
    if (!updated) throw new Error(`Client 3x-ui introuvable : ${email}.`);
  }

  async function deleteClient(email, inboundIds) {
    const ids = [].concat(inboundIds || []).map(Number);
    if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
      throw new Error('Inbound(s) invalide(s) pour la suppression du client 3x-ui.');
    }

    let deleted = false;
    for (const id of ids) {
      const inbound = await request('GET', `inbounds/get/${encodeURIComponent(id)}`);
      const settings = getInboundSettings(inbound);
      const clients = Array.isArray(settings.clients) ? settings.clients : [];
      const client = clients.find((item) =>
        typeof item.email === 'string' && item.email.toLowerCase() === String(email).toLowerCase()
      );
      if (!client) continue;

      const clientId = getClientPrimaryKey(client, String(inbound.protocol || '').toLowerCase());
      if (typeof clientId !== 'string' || !clientId) {
        throw new Error(`Identifiant API absent pour le client 3x-ui "${email}".`);
      }
      await request('POST', `inbounds/${encodeURIComponent(id)}/delClient/${encodeURIComponent(clientId)}`);
      deleted = true;
    }
    if (!deleted) throw new Error(`Client 3x-ui introuvable : ${email}.`);
  }

  return {
    isConfigured: Boolean(parsedBaseUrl && (token || (username && password))),
    getConfigurationError: () => configError,
    listInbounds: () => request('GET', 'inbounds/list'),
    getInbound: (id) => request('GET', `inbounds/get/${encodeURIComponent(id)}`),
    createInbound: (inbound) => request('POST', 'inbounds/add', inbound),
    updateInbound: (id, inbound) => request('POST', `inbounds/update/${encodeURIComponent(id)}`, inbound),
    deleteInbound: (id) => request('POST', `inbounds/del/${encodeURIComponent(id)}`),
    setInboundEnabled: (id, enabled) => request('POST', `inbounds/setEnable/${encodeURIComponent(id)}`, { enable: enabled }),
    listClients,
    listOnlineClients,
    createClient,
    updateClient,
    deleteClient,
    getClientLinks: (email) => request('GET', `clients/links/${encodeURIComponent(email)}`)
  };
}

module.exports = {
  createXuiApi,
  normalizeBaseUrl
};
