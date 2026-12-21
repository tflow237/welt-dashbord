const { createXuiApi } = require('./xuiApi');

const PANEL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function normalizeStoredPanels(storedPanels) {
  if (!storedPanels) return [];
  return Array.isArray(storedPanels) ? storedPanels : [storedPanels];
}

function compareStoredPanels(left, right) {
  if (left.id === 'default') return -1;
  if (right.id === 'default') return 1;
  const leftNumber = Number((left.id.match(/(\d+)$/) || [])[1]);
  const rightNumber = Number((right.id.match(/(\d+)$/) || [])[1]);
  if (leftNumber && rightNumber && leftNumber !== rightNumber) return leftNumber - rightNumber;
  return left.id.localeCompare(right.id);
}

function readPanelConfigs(config, storedPanels = null) {
  const savedPanels = normalizeStoredPanels(storedPanels).sort(compareStoredPanels);
  if (!String(config.XUI_PANELS_JSON || '').trim()) {
    const defaults = {
      id: 'default',
      name: '3x-ui',
      url: config.XUI_API_URL,
      allowedHosts: config.XUI_API_ALLOWED_HOSTS,
      token: config.XUI_API_TOKEN,
      username: config.XUI_API_USERNAME,
      password: config.XUI_API_PASSWORD,
      tlsServerName: config.XUI_API_TLS_SERVER_NAME
    };
    const savedById = new Map(savedPanels.map((panel) => [panel.id, panel]));
    const storedDefault = savedById.get('default');
    const normalized = [storedDefault ? { ...defaults, ...storedDefault } : defaults];
    for (const panel of savedPanels) {
      if (panel.id !== 'default') normalized.push(panel);
    }
    return normalized;
  }

  let panels;
  try {
    panels = JSON.parse(config.XUI_PANELS_JSON);
  } catch {
    throw new Error('XUI_PANELS_JSON doit contenir un tableau JSON valide.');
  }
  if (!Array.isArray(panels) || panels.length === 0 || panels.length > 32) {
    throw new Error('XUI_PANELS_JSON doit contenir de 1 à 32 panels.');
  }

  const ids = new Set();
  const normalized = panels.map((panel) => {
    if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
      throw new Error('Chaque entrée de XUI_PANELS_JSON doit être un objet.');
    }
    const id = typeof panel.id === 'string' ? panel.id.trim() : '';
    const name = typeof panel.name === 'string' ? panel.name.trim() : '';
    if (!PANEL_ID_PATTERN.test(id)) {
      throw new Error('Chaque panel XUI doit avoir un id unique en minuscules (lettres, chiffres, tirets).');
    }
    if (ids.has(id)) throw new Error(`L’id de panel XUI "${id}" est déclaré plusieurs fois.`);
    ids.add(id);
    if (!name || name.length > 80) {
      throw new Error(`Le nom du panel XUI "${id}" doit contenir de 1 à 80 caractères.`);
    }
    if (typeof panel.url !== 'string' || !panel.url.trim()) {
      throw new Error(`L’URL du panel XUI "${id}" est manquante.`);
    }
    const allowedHosts = Array.isArray(panel.allowedHosts)
      ? panel.allowedHosts
      : String(panel.allowedHosts || '').split(',');
    if (allowedHosts.some((host) => typeof host !== 'string')) {
      throw new Error(`allowedHosts doit être une liste de noms d’hôtes pour le panel "${id}".`);
    }
    for (const field of ['token', 'username', 'password', 'tlsServerName']) {
      if (panel[field] != null && typeof panel[field] !== 'string') {
        throw new Error(`Le champ ${field} du panel "${id}" doit être du texte.`);
      }
    }
    return {
      id,
      name,
      url: panel.url,
      allowedHosts,
      token: panel.token || '',
      username: panel.username || '',
      password: panel.password || '',
      tlsServerName: panel.tlsServerName || ''
    };
  });
  for (const storedPanel of savedPanels) {
    const storedIndex = normalized.findIndex((panel) => panel.id === storedPanel.id);
    if (storedIndex === -1) {
      normalized.push(storedPanel);
    } else {
      normalized[storedIndex] = { ...normalized[storedIndex], ...storedPanel };
    }
  }
  return normalized;
}

function createXuiPanels(config, createApi = createXuiApi, getStoredPanelConfigs = () => null) {
  let configError = null;
  let configs = [];
  let panels = new Map();
  const fallbackApi = createApi({});

  function reload() {
    configError = null;
    configs = [];
    panels = new Map();
    try {
      configs = readPanelConfigs(config, getStoredPanelConfigs());
      panels = new Map(configs.map((panel) => [panel.id, {
        id: panel.id,
        name: panel.name,
        api: createApi({
          baseUrl: panel.url,
          allowedHosts: panel.allowedHosts,
          token: panel.token,
          username: panel.username,
          password: panel.password,
          tlsServerName: panel.tlsServerName
        })
      }]));
    } catch (error) {
      configError = error;
    }
  }

  function getPanel(panelId = 'default') {
    if (configError) throw configError;
    const panel = panels.get(String(panelId || 'default'));
    if (!panel) throw new Error(`Le panel XUI "${panelId}" n’est pas déclaré dans XUI_PANELS_JSON.`);
    return panel;
  }

  function getApi(panelId = 'default') {
    return getPanel(panelId).api;
  }

  function getConfigurationError(panelId = 'default') {
    if (configError) return configError.message;
    try {
      const { api } = getPanel(panelId);
      if (api.getConfigurationError()) return api.getConfigurationError().message;
      if (!api.isConfigured) {
        return 'Configure une URL et un jeton API ou des identifiants admin pour ce panel 3x-ui.';
      }
      return null;
    } catch (error) {
      return error.message;
    }
  }

  function listPanels() {
    if (configError) return [];
    const profileIndices = new Map();
    let profileIndex = 0;
    for (const panel of configs) {
      if (panel.id === 'default' && !String(panel.url || '').trim()) continue;
      profileIndices.set(panel.id, ++profileIndex);
    }
    return [...panels.values()].map(({ id, name, api }) => ({
      id,
      name,
      profileIndex: profileIndices.get(id) || 1,
      configured: api.isConfigured,
      error: getConfigurationError(id)
    }));
  }

  function getPanelConfig(panelId = 'default') {
    if (configError) throw configError;
    const panel = configs.find((entry) => entry.id === String(panelId || 'default'));
    if (!panel) return null;
    return { ...panel, allowedHosts: Array.isArray(panel.allowedHosts)
      ? [...panel.allowedHosts]
      : panel.allowedHosts };
  }

  reload();

  return {
    getApi,
    getConfigurationError,
    getDefaultApi: () => {
      try {
        const defaultPanel = panels.get('default') || panels.values().next().value;
        return defaultPanel ? defaultPanel.api : fallbackApi;
      } catch {
        return fallbackApi;
      }
    },
    isConfigured: (panelId = 'default') => !getConfigurationError(panelId),
    listPanels,
    getPanelConfig,
    reload
  };
}

module.exports = { createXuiPanels, readPanelConfigs };
