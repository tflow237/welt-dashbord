const MAX_BODY_BYTES = 16 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const PROFILE_PATH = '/api/mobile/profile';
const FREE_DATA_PATH = '/api/mobile/free-data';
const LIVE_PATH = '/api/mobile/live';

function isEncryptedRequestEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1) return false;
  const { encryptedKey, iv, ciphertext } = value;
  if (typeof encryptedKey !== 'string' || typeof iv !== 'string' || typeof ciphertext !== 'string'
    || !BASE64_PATTERN.test(encryptedKey) || !BASE64_PATTERN.test(iv) || !BASE64_PATTERN.test(ciphertext)) {
    return false;
  }
  try {
    const keyBytes = Uint8Array.from(atob(encryptedKey), (character) => character.charCodeAt(0));
    const ivBytes = Uint8Array.from(atob(iv), (character) => character.charCodeAt(0));
    const ciphertextBytes = Uint8Array.from(atob(ciphertext), (character) => character.charCodeAt(0));
    return btoa(String.fromCharCode(...keyBytes)) === encryptedKey
      && keyBytes.length >= 256 && keyBytes.length <= 512
      && btoa(String.fromCharCode(...ivBytes)) === iv && ivBytes.length === 12
      && btoa(String.fromCharCode(...ciphertextBytes)) === ciphertext
      && ciphertextBytes.length >= 16 && ciphertextBytes.length <= MAX_BODY_BYTES;
  } catch {
    return false;
  }
}

function jsonResponse(body, status, extraHeaders) {
  const headers = new Headers(extraHeaders || {});
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Upgrade');
  return new Response(JSON.stringify(body), { status, headers });
}

function getApiOrigin(env) {
  if (!env.PANEL_API_ORIGIN || !env.WORKER_SHARED_SECRET) return null;
  let origin;
  try {
    origin = new URL(env.PANEL_API_ORIGIN);
  } catch {
    return null;
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/') return null;
  return origin;
}

function copyClose(source, destination) {
  source.addEventListener('close', (event) => {
    if (destination.readyState !== WebSocket.OPEN) return;
    if (event.code >= 1000 && event.code < 5000 && ![1004, 1005, 1006, 1015].includes(event.code)) {
      destination.close(event.code, event.reason);
    } else {
      destination.close();
    }
  });
  source.addEventListener('error', () => {
    if (destination.readyState === WebSocket.OPEN) destination.close(1011, 'Gateway connection error');
  });
}

function bridge(source, destination) {
  source.addEventListener('message', (event) => {
    if (destination.readyState !== WebSocket.OPEN) return;
    try {
      destination.send(event.data);
    } catch {
      destination.close(1011, 'Gateway forwarding error');
    }
  });
  copyClose(source, destination);
}

async function proxyHttp(request, env, origin, upstreamPath) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_BODY_BYTES) return jsonResponse({ error: 'Request too large.' }, 413);
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    return jsonResponse({ error: 'Expected application/json.' }, 415);
  }

  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) return jsonResponse({ error: 'Request too large.' }, 413);
  let envelope;
  try {
    envelope = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return jsonResponse({ error: 'Expected an encrypted request envelope.' }, 400);
  }
  if (!isEncryptedRequestEnvelope(envelope)) {
    return jsonResponse({ error: 'Expected an encrypted request envelope.' }, 400);
  }

  const upstream = await fetch(new URL(upstreamPath, origin), {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.WORKER_SHARED_SECRET}`,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    },
    body
  });
  const headers = new Headers();
  headers.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Access-Control-Allow-Origin', '*');
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function proxyWebSocket(request, env, origin) {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return jsonResponse({ error: 'WebSocket upgrade required.' }, 426);
  }

  const headers = new Headers(request.headers);
  headers.set('Authorization', `Bearer ${env.WORKER_SHARED_SECRET}`);
  const upstreamResponse = await fetch(new Request(new URL(LIVE_PATH, origin), {
    method: 'GET',
    headers
  }));
  if (upstreamResponse.status !== 101 || !upstreamResponse.webSocket) {
    return jsonResponse({ error: 'Live service unavailable.' }, 502);
  }

  const [clientSocket, gatewaySocket] = Object.values(new WebSocketPair());
  const upstreamSocket = upstreamResponse.webSocket;
  gatewaySocket.accept({ allowHalfOpen: true });
  upstreamSocket.accept({ allowHalfOpen: true });
  bridge(gatewaySocket, upstreamSocket);
  bridge(upstreamSocket, gatewaySocket);
  return new Response(null, { status: 101, webSocket: clientSocket });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ status: 'ok' }, 200);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Upgrade',
          'Cache-Control': 'no-store'
        }
      });
    }
    if (!['/v1/profile', '/v1/free-data', '/v1/live'].includes(url.pathname)) {
      return jsonResponse({ error: 'Not found.' }, 404);
    }

    const origin = getApiOrigin(env);
    if (!origin) return jsonResponse({ error: 'Gateway is not configured.' }, 503);

    if (url.pathname === '/v1/profile' || url.pathname === '/v1/free-data') {
      if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
      return proxyHttp(
        request,
        env,
        origin,
        url.pathname === '/v1/free-data' ? FREE_DATA_PATH : PROFILE_PATH
      );
    }
    if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed.' }, 405);
    return proxyWebSocket(request, env, origin);
  }
};
