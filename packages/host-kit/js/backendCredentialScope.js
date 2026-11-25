/** Host-owned transport state. Never couples a credential to an application or official server. */
export function backendIdentity(value) {
  if (!value) return "";
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) throw new TypeError("Invalid backend URL");
  return url.href.replace(/\/+$/, "");
}

export function credentialForBackend(provider, baseUrl) {
  return provider?.builtinKeyBackend === backendIdentity(baseUrl) ? provider?.apiKey || "" : "";
}

export function clearBackendCredential(provider) {
  for (const key of ["apiKey", "builtinKeyBackend", "builtinKeyExpiresAt", "builtinKeySurface", "builtinShortId", "builtinQuota"]) delete provider[key];
}

export function createBackendRequestScope() {
  let identity = "", controller = new AbortController();
  return {
    select(baseUrl) {
      const next = backendIdentity(baseUrl);
      if (next !== identity) {
        controller.abort(new DOMException("Backend changed", "AbortError"));
        controller = new AbortController();
        identity = next;
      }
      return { identity, signal: controller.signal };
    },
    reset() {
      controller.abort(new DOMException("Identity changed", "AbortError"));
      controller = new AbortController();
    }
  };
}
