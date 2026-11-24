/** Public HTTP conformance checks. Use only an isolated backend with a synthetic
 * AI provider: this suite issues credentials and makes two chat requests.
 * No official URL, implementation, database or administrative API is assumed. */
export async function verifyCommunityService({ request, origin, requiredFeatures = ['quota', 'chat'], onCheck = () => {} }) {
  const passed = [];
  const check = (ok, name) => { if (!ok) throw new Error(`Community contract: ${name}`); passed.push(name); onCheck(name); };
  const call = (path, body, key, headers = {}, method) => request(path, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error', credentials: 'omit'
  });
  const json = async (response, label) => {
    check(response.status === 200, `${label}: HTTP 200 (received ${response.status})`);
    check(response.headers.get('content-type')?.includes('application/json'), `${label}: JSON content type`);
    return response.json();
  };
  const failure = async (response, statuses, label) => {
    check(statuses.includes(response.status), `${label}: HTTP ${statuses.join('/')} (received ${response.status})`);
    const value = await response.json(); check(typeof value.error === 'string' && value.error.length > 0, `${label}: structured error`);
  };
  const caps = await json(await call('/v1/capabilities'), 'capabilities');
  check(caps.protocolVersion === 2 && caps.authentication?.modes?.includes('anonymous'), 'declares v2 anonymous authentication');
  for (const feature of requiredFeatures) check(caps.features?.[feature] === true, `declares ${feature}`);
  const issuance = { protocolVersion: 2, deviceId: `contract-${crypto.randomUUID()}`, ts: Date.now(), nonce: crypto.randomUUID() };
  const issued = await json(await call('/v1/auth/issue', issuance), 'anonymous issue');
  check(typeof issued.apiKey === 'string' && issued.apiKey.length > 0 && issued.expiresAt > Date.now(), 'opaque credential with expiry');
  await failure(await call('/v1/auth/issue', issuance), [409], 'issuance replay');
  const key = issued.apiKey;
  const quota = caps.features?.quota === true ? await json(await call('/v1/quota', undefined, key), 'quota') : null;
  if (quota) {
    check(quota.quota?.mode !== 'account' && Number.isFinite(quota.quota?.roundsUsed) && Number.isFinite(quota.quota?.costUsedUsdCents), 'device quota has distinct round and currency fields');
    await failure(await call('/v1/quota'), [401], 'quota requires credential');
    await failure(await call('/v1/quota', undefined, 'invalid-credential'), [401], 'invalid credential cannot fall back');
  }
  if (caps.features?.moderation === true) {
    const review = await json(await call('/v1/moderations', { input: 'A ceramic cup on a table.', turnId: crypto.randomUUID() }, key), 'bearer moderation');
    check(typeof review.allowed === 'boolean' && ['allowed', 'flagged', 'blocked'].includes(review.decision), 'moderation decision');
    await failure(await call('/v1/moderations', { input: 'A ceramic cup.', protocolVersion: 2 }), [401], 'moderation requires credential');
  }
  if (caps.features?.notifications === true) {
    const notices = await json(await call('/v1/builtin-notifications', undefined, key), 'notifications');
    check(Array.isArray(notices.notifications), 'notification collection');
  }
  if (caps.features?.models === true) {
    const models = await json(await call('/v1/models/capabilities', undefined, key), 'model capabilities');
    check(models.available === true && Array.isArray(models.formats), 'declared model availability');
  }
  if (caps.features?.textures === true) {
    const textures = await json(await call('/v1/textures/capabilities', undefined, key), 'texture capabilities');
    check(textures.enabled === true && Array.isArray(textures.providers) &&
      (textures.search?.length > 0 || textures.generate?.length > 0), 'declared texture availability');
  }
  if (caps.features?.chat === true) {
    const preflight = await call('/v1/chat/completions', undefined, undefined, {
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type,idempotency-key'
    }, 'OPTIONS');
    check(preflight.ok && [origin, '*'].includes(preflight.headers.get('access-control-allow-origin')), 'browser CORS preflight');
    const allowedHeaders = (preflight.headers.get('access-control-allow-headers') || '').toLowerCase().split(',').map(h => h.trim());
    check(['authorization', 'content-type', 'idempotency-key'].every(h => allowedHeaders.includes(h) || allowedHeaders.includes('*')), 'browser request headers');
    const body = { messages: [{ role: 'user', content: 'Return a short greeting.' }], stream: false };
    const reply = await json(await call('/v1/chat/completions', body, key, { 'Idempotency-Key': crypto.randomUUID() }), 'chat');
    check(typeof reply.choices?.[0]?.message?.content === 'string', 'compatible chat message');
    const streamed = await call('/v1/chat/completions', { ...body, stream: true }, key, { 'Idempotency-Key': crypto.randomUUID() });
    check(streamed.ok && streamed.headers.get('content-type')?.includes('text/event-stream'), 'SSE response');
    check(!streamed.headers.has('set-cookie'), 'provider cookie is not forwarded');
    const reader = streamed.body.getReader(), decoder = new TextDecoder(); let text = '';
    try { for (;;) { const { done, value } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); } text += decoder.decode(); }
    finally { reader.releaseLock(); }
    const events = text.replace(/\r\n/g, '\n').split('\n\n').flatMap(block => {
      const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart());
      return data.length ? [data.join('\n')] : [];
    });
    check(events.at(-1) === '[DONE]' && events.filter(x => x === '[DONE]').length === 1, 'one terminal SSE completion');
    const payloads = events.slice(0, -1).map(value => JSON.parse(value));
    check(payloads.some(x => typeof x.choices?.[0]?.delta?.content === 'string') && !payloads.some(x => x.error), 'stream contains content without hidden failure');
    if (quota) {
      const after = await json(await call('/v1/quota', undefined, key), 'settled quota');
      check(after.quota.roundsUsed === quota.quota.roundsUsed + 2, 'only two successful chats consume rounds');
    }
  }
  return { protocolVersion: 2, checks: passed.length, passed };
}
