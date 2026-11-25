import { test } from "node:test";
import assert from "node:assert/strict";
import { backendIdentity, credentialForBackend, clearBackendCredential, createBackendRequestScope } from "../../packages/host-kit/js/backendCredentialScope.js";

test("credentials are bound to an exact normalized backend, including path", () => {
  const provider = { apiKey: "secret", builtinKeyBackend: "https://one.test/api" };
  assert.equal(credentialForBackend(provider, "https://one.test/api/"), "secret");
  assert.equal(credentialForBackend(provider, "https://one.test/other"), "");
  assert.equal(credentialForBackend(provider, "https://two.test/api"), "");
  assert.equal(credentialForBackend({ apiKey: "legacy" }, "https://one.test"), "");
  assert.throws(() => backendIdentity("https://password@one.test"));
});
test("switch and account-scope reset cancel old requests; unrelated settings do not", () => {
  const scope = createBackendRequestScope();
  const first = scope.select("https://one.test");
  assert.equal(scope.select("https://one.test/").signal, first.signal);
  const second = scope.select("https://two.test");
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);
  scope.reset();
  assert.equal(second.signal.aborted, true);
});
test("clearing a backend credential preserves user-supplied provider metadata", () => {
  const provider = { id: "builtin", apiKey: "secret", builtinQuota: {}, builtinKeyBackend: "https://one.test", model: "user choice" };
  clearBackendCredential(provider);
  assert.deepEqual(provider, { id: "builtin", model: "user choice" });
});
