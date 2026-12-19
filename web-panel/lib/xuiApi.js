const https = require('node:https');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const TLS_SERVER_NAME_PATTERN = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/;

function createTlsLoopbackFetch(serverName) {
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

function normalizeBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('XUI_API_URL n’est pas configurée.');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('XUI_API_URL doit être une URL valide.');
  }

  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('XUI_API_URL doit pointer vers 3x-ui sur le VPS local (localhost ou adresse loopback).');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('XUI_API_URL ne doit pas contenir d’identifiants, de paramètres ou de fragment.');
  }

  url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
  return url;
}

function createXuiApi({
  baseUrl,
  token,
  username,
  password,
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
      parsedBaseUrl = normalizeBaseUrl(baseUrl);
    } catch (error) {
      configError = error;
    }
  }
  if (tlsServerName && !configError && (!TLS_SERVER_NAME_PATTERN.test(tlsServerName) || !parsedBaseUrl || parsedBaseUrl.protocol !== 'https:')) {
    configError = new Error('XUI_API_TLS_SERVER_NAME doit être un nom DNS valide et requiert une URL HTTPS.');
  }
  const requestFetch = fetchImpl || (tlsServerName ? createTlsLoopbackFetch(tlsServerName) : globalThis.fetch);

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

  return {
    isConfigured: Boolean(parsedBaseUrl && (token || (username && password))),
    getConfigurationError: () => configError,
    listInbounds: () => request('GET', 'inbounds/list'),
    getInbound: (id) => request('GET', `inbounds/get/${encodeURIComponent(id)}`),
    createInbound: (inbound) => request('POST', 'inbounds/add', inbound),
    updateInbound: (id, inbound) => request('POST', `inbounds/update/${encodeURIComponent(id)}`, inbound),
    deleteInbound: (id) => request('POST', `inbounds/del/${encodeURIComponent(id)}`),
    setInboundEnabled: (id, enabled) => request('POST', `inbounds/setEnable/${encodeURIComponent(id)}`, { enable: enabled }),
    listClients: () => request('GET', 'clients/list'),
    createClient: (payload) => request('POST', 'clients/add', payload),
    updateClient: (email, patch) => request('POST', `clients/update/${encodeURIComponent(email)}`, patch),
    deleteClient: (email) => request('POST', `clients/del/${encodeURIComponent(email)}`),
    getClientLinks: (email) => request('GET', `clients/links/${encodeURIComponent(email)}`)
  };
}

module.exports = {
  createXuiApi,
  normalizeBaseUrl
};
