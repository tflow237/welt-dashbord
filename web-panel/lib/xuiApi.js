const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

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

function createXuiApi({ baseUrl, token, fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  let parsedBaseUrl = null;
  let configError = null;
  if (baseUrl) {
    try {
      parsedBaseUrl = normalizeBaseUrl(baseUrl);
    } catch (error) {
      configError = error;
    }
  }

  async function request(method, path, body) {
    if (configError) throw configError;
    if (!parsedBaseUrl || !token) {
      throw new Error('Configure XUI_API_URL et XUI_API_TOKEN dans le fichier .env.');
    }

    const url = new URL(`panel/api/${path.replace(/^\/+/, '')}`, parsedBaseUrl);
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch (error) {
      if (error && error.name === 'TimeoutError') {
        throw new Error('Délai dépassé lors de la connexion à 3x-ui.');
      }
      throw new Error(`Connexion à 3x-ui impossible : ${error.message}`);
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
    isConfigured: Boolean(parsedBaseUrl && token),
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
