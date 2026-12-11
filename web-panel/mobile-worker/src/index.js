const MAX_BODY_BYTES = 16 * 1024;
const PROFILE_PATH = '/api/mobile/profile';
const LIVE_PATH = '/api/mobile/live';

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

async function proxyHttp(request, env, origin) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_BODY_BYTES) return jsonResponse({ error: 'Request too large.' }, 413);
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    return jsonResponse({ error: 'Expected application/json.' }, 415);
  }

  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) return jsonResponse({ error: 'Request too large.' }, 413);

  const upstream = await fetch(new URL(PROFILE_PATH, origin), {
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
    if (url.pathname !== '/v1/profile' && url.pathname !== '/v1/live') {
      return jsonResponse({ error: 'Not found.' }, 404);
    }

    const origin = getApiOrigin(env);
    if (!origin) return jsonResponse({ error: 'Gateway is not configured.' }, 503);

    if (url.pathname === '/v1/profile') {
      if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);
      return proxyHttp(request, env, origin);
    }
    if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed.' }, 405);
    return proxyWebSocket(request, env, origin);
  }
};
