import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

test('health endpoint is public and does not expose configuration', async () => {
  const response = await worker.fetch(new Request('https://worker.test/health'), {
    PANEL_API_ORIGIN: 'https://panel.example',
    WORKER_SHARED_SECRET: 'not-returned'
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('gateway rejects unconfigured upstream without attempting a request', async () => {
  const response = await worker.fetch(new Request('https://worker.test/v1/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  }), {});

  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /not configured/i);
});

test('gateway rejects unsupported paths and methods', async () => {
  const notFound = await worker.fetch(new Request('https://worker.test/other'), {});
  const methodNotAllowed = await worker.fetch(new Request('https://worker.test/v1/profile'), {
    PANEL_API_ORIGIN: 'https://panel.example',
    WORKER_SHARED_SECRET: 'secret'
  });

  assert.equal(notFound.status, 404);
  assert.equal(methodNotAllowed.status, 405);
});

test('gateway forwards the encrypted mobile profile envelope without modifying it', async () => {
  const originalFetch = globalThis.fetch;
  const encryptedEnvelope = JSON.stringify({
    version: 1,
    ciphertext: 'encrypted-xray-v2ray-profile'
  });
  let upstreamRequest;
  globalThis.fetch = async (url, options) => {
    upstreamRequest = { url: String(url), options };
    return new Response(encryptedEnvelope, {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const requestBody = JSON.stringify({
      version: 1,
      encryptedKey: Buffer.alloc(256, 1).toString('base64'),
      iv: Buffer.alloc(12, 2).toString('base64'),
      ciphertext: Buffer.alloc(32, 3).toString('base64')
    });
    const response = await worker.fetch(new Request('https://worker.test/v1/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody
    }), {
      PANEL_API_ORIGIN: 'https://panel.example',
      WORKER_SHARED_SECRET: 'worker-only-secret'
    });

    assert.equal(response.status, 200);
    assert.equal(await response.text(), encryptedEnvelope);
    assert.equal(upstreamRequest.url, 'https://panel.example/api/mobile/profile');
    assert.equal(upstreamRequest.options.headers.Authorization, 'Bearer worker-only-secret');
    assert.equal(Buffer.from(upstreamRequest.options.body).toString('utf8'), requestBody);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('gateway forwards the separate encrypted FREE DATA request to the VPS endpoint', async () => {
  const originalFetch = globalThis.fetch;
  const encryptedEnvelope = JSON.stringify({ version: 1, ciphertext: 'encrypted-free-data' });
  let upstreamRequest;
  globalThis.fetch = async (url, options) => {
    upstreamRequest = { url: String(url), options };
    return new Response(encryptedEnvelope, { status: 200 });
  };

  try {
    const requestBody = JSON.stringify({
      version: 1,
      encryptedKey: Buffer.alloc(256, 1).toString('base64'),
      iv: Buffer.alloc(12, 2).toString('base64'),
      ciphertext: Buffer.alloc(32, 3).toString('base64')
    });
    const response = await worker.fetch(new Request('https://worker.test/v1/free-data', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: requestBody
    }), {
      PANEL_API_ORIGIN: 'https://panel.example',
      WORKER_SHARED_SECRET: 'worker-only-secret'
    });

    assert.equal(response.status, 200);
    assert.equal(upstreamRequest.url, 'https://panel.example/api/mobile/free-data');
    assert.equal(upstreamRequest.options.headers.Authorization, 'Bearer worker-only-secret');
    assert.equal(Buffer.from(upstreamRequest.options.body).toString('utf8'), requestBody);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('gateway refuses plaintext mobile profile requests', async () => {
  const response = await worker.fetch(new Request('https://worker.test/v1/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ installationId: 'A'.repeat(43), devicePublicKey: 'public-key' })
  }), {
    PANEL_API_ORIGIN: 'https://panel.example',
    WORKER_SHARED_SECRET: 'worker-only-secret'
  });

  assert.equal(response.status, 400);
});
