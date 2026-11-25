/** Optional, framework-independent community service transport. No official service,
 * account system, database, device fingerprint or request-signing secret is assumed. */
export class CommunityServiceError extends Error {
  constructor(message, { status = 0, code = "SERVICE_ERROR", details, cause } = {}) {
    super(message, { cause });
    this.name = "CommunityServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeCommunityServiceUrl(value) {
  const url = new URL(String(value));
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new TypeError("Service URL must be an HTTP(S) base URL without credentials, query or fragment.");
  }
  return url.href.replace(/\/+$/, "");
}

function endpoint(base, path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\#]/.test(path)) {
    throw new TypeError("Service paths must be relative to the configured backend.");
  }
  const target = new URL(base + path);
  const root = new URL(base);
  if (target.origin !== root.origin || !target.pathname.startsWith(root.pathname.replace(/\/$/, "") + "/")) {
    throw new TypeError("Service path escapes the configured backend.");
  }
  return target.href;
}

const abortError = () => new DOMException("Backend changed or request cancelled.", "AbortError");

/**
 * Authentication is explicit: none, bearer, anonymous, or a caller-provided adapter.
 * The adapter may issue a token through the supplied same-backend request function.
 * It cannot cause this client to send cookies or bearer tokens to another origin.
 */
export function createCommunityServiceClient(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("fetch is required.");
  let baseUrl = normalizeCommunityServiceUrl(options.baseUrl);
  let authentication = options.authentication || { mode: "none" };
  let token = authentication.mode === "bearer" ? String(authentication.token || "") : "";
  let generation = 0;
  let scope = new AbortController();
  let capabilities = null;
  let issuing = null;

  function current(expected) {
    if (expected !== generation || scope.signal.aborted) throw abortError();
  }

  async function raw(path, init = {}, { authenticated = true, expected = generation } = {}) {
    current(expected);
    const url = endpoint(baseUrl, path);
    const headers = new Headers(init.headers);
    // Only this client's current credential is allowed to authorize a request.
    headers.delete("Authorization");
    headers.delete("Cookie");
    if (authenticated && token) headers.set("Authorization", `Bearer ${token}`);
    const signal = init.signal ? AbortSignal.any([scope.signal, init.signal]) : scope.signal;
    if (authenticated && authentication.mode === "custom" && typeof authentication.headers === "function") {
      const additional = new Headers(await authentication.headers({ url, method: init.method || "GET", signal }));
      current(expected);
      additional.forEach((value, name) => { if (name.toLowerCase() !== "cookie") headers.set(name, value); });
    }
    if (signal.aborted) throw abortError();
    const response = await fetchImpl(url, {
      ...init, headers, signal, credentials: "omit", redirect: "error"
    });
    current(expected);
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      current(expected);
      throw new CommunityServiceError(payload.message || `Service request failed (${response.status}).`, {
        status: response.status, code: typeof payload.error === "string" ? payload.error : "HTTP_ERROR",
        details: payload.details
      });
    }
    return response;
  }

  async function json(path, init, context) {
    const expected = context?.expected ?? generation;
    const response = await raw(path, init, { ...context, expected });
    const result = response.status === 204 ? null : await response.json();
    current(expected);
    return result;
  }

  async function discover(options = {}) {
    const expected = generation;
    const value = await json("/v1/capabilities", { method: "GET", signal: options.signal }, { authenticated: false, expected });
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new CommunityServiceError("Invalid capabilities.", { code: "INVALID_CAPABILITIES" });
    capabilities = value;
    return value;
  }

  async function authorize() {
    if (token || authentication.mode === "none") return;
    if (authentication.mode === "custom" && !authentication.issue && typeof authentication.headers === "function") return;
    if (authentication.mode === "bearer") throw new CommunityServiceError("An API key is required.", { code: "CREDENTIAL_REQUIRED" });
    if (issuing) return issuing;
    const expected = generation;
    const selected = authentication;
    const task = (async () => {
      const issue = selected.issue;
      let result;
      if (typeof issue === "function") {
        result = await issue({
          request: (path, init) => json(path, init, { authenticated: false, expected }),
          signal: scope.signal
        });
      } else if (selected.mode === "anonymous") {
        const declared = capabilities || await discover();
        if (!declared.authentication?.modes?.includes("anonymous")) {
          throw new CommunityServiceError("Backend does not declare anonymous credentials.", { code: "AUTH_MODE_UNSUPPORTED" });
        }
        if (declared.protocolVersion !== 2) throw new CommunityServiceError("Unsupported anonymous protocol version.", { code: "PROTOCOL_VERSION_UNSUPPORTED" });
        if (!selected.clientId) throw new TypeError("Anonymous authentication requires a host-provided clientId.");
        result = await json("/v1/auth/issue", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ protocolVersion: 2, deviceId: selected.clientId, ts: Date.now(), nonce: crypto.randomUUID() })
        }, { authenticated: false, expected });
      } else {
        throw new CommunityServiceError("Unknown authentication adapter.", { code: "AUTH_MODE_UNSUPPORTED" });
      }
      current(expected);
      if (!result?.apiKey || typeof result.apiKey !== "string") throw new CommunityServiceError("Backend returned no credential.", { code: "INVALID_CREDENTIAL" });
      token = result.apiKey;
    })();
    issuing = task;
    try { await task; } finally { if (issuing === task) issuing = null; }
  }

  return {
    get baseUrl() { return baseUrl; },
    discover,
    /** No silent fallback or auth downgrade after a 401/403/network failure. */
    async request(path, init = {}) {
      const expected = generation;
      await authorize();
      current(expected);
      return raw(path, init, { expected });
    },
    async requestJson(path, init = {}) {
      const expected = generation;
      await authorize();
      current(expected);
      return json(path, init, { expected });
    },
    configure(next) {
      // Validate before cancelling the usable configuration.
      const nextBase = normalizeCommunityServiceUrl(next.baseUrl ?? baseUrl);
      scope.abort();
      generation++;
      scope = new AbortController();
      baseUrl = nextBase;
      authentication = next.authentication || { mode: "none" };
      token = authentication.mode === "bearer" ? String(authentication.token || "") : "";
      capabilities = null;
      issuing = null;
    },
    dispose() { scope.abort(); generation++; token = ""; capabilities = null; issuing = null; }
  };
}
