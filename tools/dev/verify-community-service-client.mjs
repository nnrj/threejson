import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommunityServiceClient, normalizeCommunityServiceUrl } from "../../packages/host-kit/js/communityServiceClient.js";

test("independent service works without official APIs, accounts, cookies or discovery", async () => {
  const calls = [];
  const client = createCommunityServiceClient({ baseUrl: "http://localhost:7654/custom", authentication: { mode: "bearer", token: "own-key" }, fetch: async (url, init) => {
    calls.push(url); assert.equal(init.headers.get("Authorization"), "Bearer own-key");
    assert.equal(init.credentials, "omit"); assert.equal(init.redirect, "error");
    return Response.json({ choices: [{ message: { content: "independent" } }] });
  } });
  assert.equal((await client.requestJson("/v1/chat/completions", { method: "POST" })).choices[0].message.content, "independent");
  assert.deepEqual(calls, ["http://localhost:7654/custom/v1/chat/completions"]);
});

test("anonymous issue is declared, coalesced and backend-specific", async () => {
  let issued = 0;
  const client = createCommunityServiceClient({ baseUrl: "https://self.example", authentication: { mode: "anonymous", clientId: "local-client" }, fetch: async (url, init) => {
    if (url.endsWith("capabilities")) return Response.json({ protocolVersion: 2, authentication: { modes: ["anonymous"] } });
    if (url.endsWith("issue")) { issued++; assert.equal(init.headers.has("Authorization"), false); assert.equal(JSON.parse(init.body).deviceId, "local-client"); return Response.json({ apiKey: "anonymous-key" }); }
    assert.equal(init.headers.get("Authorization"), "Bearer anonymous-key"); return Response.json({ ok: true });
  } });
  await Promise.all([client.requestJson("/v1/quota"), client.requestJson("/v1/quota")]);
  assert.equal(issued, 1);
});

test("backend switch cancels old reads and never forwards the old key", async () => {
  let release;
  let oldSignal;
  const client = createCommunityServiceClient({ baseUrl: "https://old.example", authentication: { mode: "bearer", token: "old-key" }, fetch: async (url, init) => {
    if (url.includes("old.example")) { oldSignal = init.signal; await new Promise(resolve => { release = resolve; }); }
    else assert.equal(init.headers.has("Authorization"), false);
    return Response.json({ ok: true });
  } });
  const pending = client.requestJson("/v1/quota");
  await new Promise(resolve => setImmediate(resolve));
  client.configure({ baseUrl: "https://new.example" });
  assert.equal(oldSignal.aborted, true); release();
  await assert.rejects(pending, { name: "AbortError" });
  await client.requestJson("/v1/chat/completions");
});

test("expired auth does not downgrade, retry charges or call official fallback", async () => {
  let calls = 0;
  const client = createCommunityServiceClient({ baseUrl: "https://self.example", authentication: { mode: "bearer", token: "expired" }, fetch: async () => { calls++; return Response.json({ error: "TOKEN_EXPIRED" }, { status: 401 }); } });
  await assert.rejects(client.requestJson("/v1/chat/completions"), { code: "TOKEN_EXPIRED", status: 401 });
  assert.equal(calls, 1);
});

test("reject executable URLs, embedded credentials and endpoint escape", async () => {
  for (const value of ["javascript:alert(1)", "https://user:pass@self.example", "https://self.example/?token=x"]) assert.throws(() => normalizeCommunityServiceUrl(value));
  const client = createCommunityServiceClient({ baseUrl: "https://self.example/api", fetch: async () => { throw Error("must not fetch"); } });
  for (const path of ["https://other.example", "//other.example", "/../outside", "/\\other.example"]) await assert.rejects(client.request(path), TypeError);
});

test("no capability means unsupported, not an invented free service", async () => {
  const client = createCommunityServiceClient({ baseUrl: "https://self.example", authentication: { mode: "anonymous", clientId: "client" }, fetch: async () => Response.json({ features: {} }) });
  await assert.rejects(client.requestJson("/v1/quota"), { code: "AUTH_MODE_UNSUPPORTED" });
});

test("explicit host authentication can use its own header without cookies or account APIs", async () => {
  const client = createCommunityServiceClient({ baseUrl: "https://self.example/managed", authentication: { mode: "custom", headers: ({url,method}) => {
    assert.equal(url,"https://self.example/managed/v1/quota");assert.equal(method,"GET");
    return {"X-Client-Credential":"host-owned-key",Cookie:"must-not-send"};
  } }, fetch: async (url,init) => {
    assert.equal(init.headers.get("X-Client-Credential"),"host-owned-key");
    assert.equal(init.headers.has("Cookie"),false);assert.equal(init.credentials,"omit");return Response.json({ok:true});
  } });
  assert.equal((await client.requestJson("/v1/quota")).ok,true);
});

test("an asynchronous auth adapter cannot release old credentials after switching backend", async () => {
  let release,entered; const started=new Promise(resolve=>entered=resolve);
  const client=createCommunityServiceClient({baseUrl:"https://old.example",authentication:{mode:"custom",headers:async()=>{entered();await new Promise(resolve=>release=resolve);return {Authorization:"Bearer old-key"};}},fetch:async()=>{throw Error("must not send old authorization");}});
  const old=client.requestJson("/v1/quota");await started;client.configure({baseUrl:"https://new.example"});release();
  await assert.rejects(old,{name:"AbortError"});
});
