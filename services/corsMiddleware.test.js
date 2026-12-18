const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createCorsMiddleware } = require('./corsMiddleware');

test('CORS mantiene los origenes autorizados y rechaza otros sin error 500', async () => {
  const app = express();
  app.use(...createCorsMiddleware(origin => !origin || origin === 'https://frontend.example'));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/health`;
  try {
    const denied = await fetch(url, { headers: { Origin: 'https://otro.example' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await denied.json(), { message: 'Origen no autorizado.' });

    const allowed = await fetch(url, { headers: { Origin: 'https://frontend.example' } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://frontend.example');
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

    const preflight = await fetch(url, { method: 'OPTIONS', headers: {
      Origin: 'https://frontend.example', 'Access-Control-Request-Method': 'GET',
    } });
    assert.equal(preflight.status, 204);
    const health = await fetch(url);
    assert.equal(health.status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});