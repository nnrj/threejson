import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const contract = new URL("../core/texture/textureProvider.js", import.meta.url).href;
for (const path of ["../packages/host-kit/js/textureProviderClient.js", "../tools/scene-host/shared/js/textureProviderClient.js"]) {
  const source = (await readFile(new URL(path, import.meta.url), "utf8")).replace('"threejson/texture"', JSON.stringify(contract));
  const { createTextureServiceProvider, createTextureProxyUrl, resolveTextureServiceCredentials, TEXTURE_SERVICE_TRANSPORT_VERSION } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  test(path + ": choosing a custom service does not copy builtin credentials", () => {
    assert.equal(TEXTURE_SERVICE_TRANSPORT_VERSION, 2);
    const builtin = { builtinBaseUrl: "https://builtin.example", builtinApiKey: "bound-secret", allowBuiltin: true };
    assert.deepEqual(resolveTextureServiceCredentials({ ...builtin, customUrl: "https://other.example/" }), { baseUrl: "https://other.example", apiKey: "" });
    assert.deepEqual(resolveTextureServiceCredentials({ ...builtin, customUrl: "https://other.example", customKey: "explicit-key" }), { baseUrl: "https://other.example", apiKey: "explicit-key" });
    assert.deepEqual(resolveTextureServiceCredentials(builtin), { baseUrl: "https://builtin.example", apiKey: "bound-secret" });
    assert.deepEqual(resolveTextureServiceCredentials({ ...builtin, allowBuiltin: false }), { baseUrl: "", apiKey: "" });
  });
  test(path + ": capability-gated retry identity and credential-safe transport", async () => {
    const calls = []; let failures = 1;
    const provider = createTextureServiceProvider({ baseUrl: "https://independent.example/backend", apiKey: "fixture-key",
      fetch: async (url, init) => {
        calls.push({ url, init });
        assert.equal(init.credentials, "omit"); assert.equal(init.redirect, "error");
        assert.equal(init.headers.get("Authorization"), "Bearer fixture-key");
        if (url.endsWith("/capabilities")) return Response.json({ idempotencyRequired: true, generate: ["image"] });
        if (failures-- > 0) return Response.json({ error: "SYNTHETIC_UNCERTAIN", details: { retrySubmitted: false } }, { status: 503 });
        return Response.json({ state: "partial", candidates: [{ id: "receipt-only" }] });
      } });
    const payload = { prompt: "synthetic" }, controller = new AbortController();
    await assert.rejects(provider.generate(payload, { signal: controller.signal }), e => e.code === "SYNTHETIC_UNCERTAIN" && e.details.retrySubmitted === false);
    assert.equal(calls.length, 2, "No automatic resubmission");
    const result = await provider.generate(payload); assert.equal(result.state, "partial");
    assert.equal(calls[1].init.headers.get("Idempotency-Key"), calls[2].init.headers.get("Idempotency-Key"));
    await provider.generate({ prompt: "synthetic" });
    assert.notEqual(calls[2].init.headers.get("Idempotency-Key"), calls[3].init.headers.get("Idempotency-Key"));
    assert.equal(calls[1].init.signal, controller.signal);
    assert.ok(calls.every(c => !c.url.includes("fixture-key")));
  });
  test(path + ": old service does not receive new mandatory headers and explicit host transport is supported", async () => {
    const calls = [];
    const provider = createTextureServiceProvider({ baseUrl: "https://custom.example", requestJson: async (path, init) => {
      calls.push({ path, init }); return path.endsWith("/capabilities") ? { generate: ["image"] } : { candidates: [] };
    } });
    await provider.generate({ prompt: "legacy" });
    assert.equal(calls[1].init.headers["Idempotency-Key"], undefined);
    assert.equal(calls[1].init.headers.Authorization, undefined);
    const object = "https://custom.example/v1/textures/objects/abc", preview = "https://custom.example/v1/textures/proxy?ticket=opaque";
    assert.equal(createTextureProxyUrl("https://custom.example", "must-not-append", object), object);
    assert.equal(createTextureProxyUrl("https://custom.example", "must-not-append", preview), preview);
    const nested = "https://custom.example/backend/v1/textures/proxy?ticket=opaque";
    assert.equal(createTextureProxyUrl("https://custom.example/backend", "must-not-append", nested), nested);
  });
}
