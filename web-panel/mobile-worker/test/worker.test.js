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
