import { TextureAcquisitionProvider } from "threejson/texture";

/** Hosts can reject obsolete installed adapters before sending credentials or paid work. */
export const TEXTURE_SERVICE_TRANSPORT_VERSION = 2;

/** An explicitly selected URL never inherits a different service's credential. */
export function resolveTextureServiceCredentials({ customUrl = "", customKey = "", builtinBaseUrl = "", builtinApiKey = "", allowBuiltin = false } = {}) {
  const custom = normalizeBaseUrl(customUrl);
  if (custom) return { baseUrl: custom, apiKey: String(customKey || "").trim() };
  return { baseUrl: allowBuiltin ? normalizeBaseUrl(builtinBaseUrl) : "", apiKey: String(customKey || (allowBuiltin ? builtinApiKey : "") || "").trim() };
}

function normalizeBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

async function readJsonResponse(response) {
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { message: text }; }
  if (!response.ok) {
    const error = new Error(body?.message || body?.error || `Texture service returned HTTP ${response.status}.`);
    error.status = response.status;
    error.details = body?.details;
    error.code = body?.error || body?.code || "TEXTURE_SERVICE_ERROR";
    throw error;
  }
  return body || {};
}

/** Browser-side client for the neutral texture service contract. Provider-specific adapters stay
 * behind threebox-server and are never imported into ThreeJSON. */
export function createTextureServiceProvider(options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const apiKey = String(options.apiKey || "").trim();
  if (!baseUrl || (!apiKey && typeof options.requestJson !== "function")) return null;
  let capabilities;
  const requestKeys = new WeakMap();

  const request = async (path, init = {}, context = {}) => {
    if (typeof options.requestJson === "function") return options.requestJson(path, init, context);
    const headers = new Headers(init.headers || {});
    headers.set("Authorization", `Bearer ${apiKey}`);
    if (init.body != null) headers.set("Content-Type", "application/json");
    const response = await (options.fetch || globalThis.fetch)(`${baseUrl}${path}`, {
      ...init,
      headers,
      credentials: "omit",
      redirect: "error",
      signal: context.signal
    });
    return readJsonResponse(response);
  };

  const discover = async (context = {}) => {
    if (!capabilities) capabilities = request("/v1/textures/capabilities", { method: "GET" }, context).catch(error => { capabilities = null; throw error; });
    return capabilities;
  };
  return new TextureAcquisitionProvider({
    capabilities: discover,
    search: (payload, context) => request("/v1/textures/search", { method: "POST", body: JSON.stringify(payload) }, context),
    generate: async (payload, context = {}) => {
      const declared = await discover(context);
      const headers = {};
      if (declared?.idempotencyRequired === true) {
        let key = context.idempotencyKey || requestKeys.get(payload);
        if (!key) { key = globalThis.crypto.randomUUID(); requestKeys.set(payload, key); }
        if (!/^[A-Za-z0-9_:-]{16,128}$/.test(key)) throw new TypeError("Invalid texture idempotency key.");
        headers["Idempotency-Key"] = key;
      }
      // No automatic retry or fallback after a potentially billable request.
      return request("/v1/textures/generate", { method: "POST", headers, body: JSON.stringify(payload) }, context);
    },
    persist: (payload, context) => request("/v1/textures/persist", { method: "POST", body: JSON.stringify(payload) }, context)
  });
}

export function createTextureProxyUrl(baseUrl, apiKey, sourceUrl) {
  const base = normalizeBaseUrl(baseUrl);
  const key = String(apiKey || "").trim();
  const source = String(sourceUrl || "").trim();
  if (!base || !key || !source || !/^https?:\/\//i.test(source)) return source;
  const parsed = new URL(source), endpoint = new URL(base + "/");
  const relative = parsed.pathname.slice(endpoint.pathname.length);
  if (parsed.origin === endpoint.origin && parsed.pathname.startsWith(endpoint.pathname) &&
      (/^v1\/(?:textures|models)\/objects\//.test(relative) || relative === "v1/textures/proxy" && parsed.searchParams.has("ticket"))) return source;
  const url = new URL(`${base}/v1/textures/proxy`);
  url.searchParams.set("url", source);
  url.searchParams.set("key", key);
  return url.href;
}

