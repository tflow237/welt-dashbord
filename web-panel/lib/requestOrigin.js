function normalizeHostname(value) {
  if (!value) return '';
  const raw = String(value).trim().toLowerCase();
  try {
    return raw.includes('://') ? new URL(raw).hostname.toLowerCase() : raw.split(':')[0].toLowerCase();
  } catch {
    return raw.split(':')[0].toLowerCase();
  }
}

function validateRequestOrigin(req, config) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
  const source = req.get('Origin') || req.get('Referer');
  if (!source) return true;

  try {
    const supplied = new URL(source);
    const requestHost = req.get('host');
    if (!requestHost) return false;

    const requestHostname = normalizeHostname(requestHost);
    const configuredHostname = normalizeHostname(config.DOMAIN);
    const suppliedHostname = supplied.hostname.toLowerCase();
    if (suppliedHostname !== requestHostname &&
        (!configuredHostname || suppliedHostname !== configuredHostname)) {
      return false;
    }

    const forwardedProtocol = req.get('X-Forwarded-Proto');
    const forwarded = config.BEHIND_TLS_PROXY && forwardedProtocol
      ? String(forwardedProtocol).split(',')[0].trim().toLowerCase()
      : '';
    const requestProtocol = forwarded || req.protocol.toLowerCase();

    if (supplied.protocol === `${requestProtocol}:`) return true;

    // Some TLS terminators forward a TLS request to Nginx as HTTP and/or replace
    // X-Forwarded-Proto inconsistently. In Nginx mode the browser-facing origin
    // is HTTPS, while Express may correctly see the internal HTTP hop.
    if (config.TLS_MODE === 'nginx' &&
        config.BEHIND_TLS_PROXY &&
        supplied.protocol === 'https:') {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

module.exports = { normalizeHostname, validateRequestOrigin };
