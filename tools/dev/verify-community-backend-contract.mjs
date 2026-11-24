import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyCommunityService } from './contracts/community-service.mjs';

// Deliberately independent implementation: no Worker/Java/official client imports.
// It only models the public contract, not any production authentication mechanism.
function independentFixture() {
  let used = 0; const nonces = new Set(), token = crypto.randomUUID();
  return async (path, init) => {
    const headers = new Headers(init.headers), body = init.body ? JSON.parse(init.body) : {};
    const error = (status, code) => Response.json({ error: code, message: code }, { status });
    if (init.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': headers.get('Origin'), 'Access-Control-Allow-Headers': 'authorization,content-type,idempotency-key'
    } });
    if (path === '/v1/capabilities') return Response.json({ protocolVersion: 2, authentication: { modes: ['anonymous'] }, features: { quota: true, chat: true, moderation: true, notifications: true } });
    if (path === '/v1/auth/issue') {
      if (nonces.has(body.nonce)) return error(409, 'NONCE_USED'); nonces.add(body.nonce);
      return Response.json({ apiKey: token, expiresAt: Date.now() + 60000 });
    }
    if (headers.get('Authorization') !== `Bearer ${token}`) return error(401, 'AUTH_REQUIRED');
    if (path === '/v1/quota') return Response.json({ quota: { mode: 'device', roundsUsed: used, costUsedUsdCents: 0 } });
    if (path === '/v1/moderations') return Response.json({ allowed: true, decision: 'allowed', action: 'none' });
    if (path === '/v1/builtin-notifications') return Response.json({ notifications: [] });
    if (path === '/v1/chat/completions') {
      used++;
      if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }] });
      const bytes = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n');
      // Splitting UTF-8 code points must not corrupt the contract reader.
      return new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return error(404, 'NOT_FOUND');
  };
}

test('independent anonymous service runs the same public HTTP checks', async () => {
  const report = await verifyCommunityService({ request: independentFixture(), origin: 'https://independent.example' });
  assert.ok(report.checks > 30);
});

test('conformance rejects an advertised moderation API that still requires private signing', async () => {
  const request = independentFixture();
  await assert.rejects(verifyCommunityService({ origin: 'https://independent.example', request: (path, init) =>
    path === '/v1/moderations' ? Response.json({ error: 'LEGACY_SIGNATURE_REQUIRED' }, { status: 401 }) : request(path, init)
  }), /bearer moderation/);
});

test('conformance rejects a truncated stream instead of reporting completion', async () => {
  const request = independentFixture();
  await assert.rejects(verifyCommunityService({ origin: 'https://independent.example', request: (path, init) =>
    path === '/v1/chat/completions' && init.method === 'POST' && JSON.parse(init.body).stream
      ? new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }) : request(path, init)
  }), /terminal SSE completion/);
});
