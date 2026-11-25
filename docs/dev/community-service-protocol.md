# Community service protocol

[中文](community-service-protocol.zh.md) · [Product boundaries](threebox-service-boundaries.md)

ThreeBox is usable without an account and without an official server. This HTTP
contract describes an optional managed service, not a ThreeJSON Core dependency.
Workers, Java and independently written servers are equal implementations.

## Profiles

1. **Direct AI**: an ordinary OpenAI-compatible provider configured by the user.
   Only the selected AI API is needed. No capability, quota, device or admin API is
   required. Use the existing provider adapters.
2. **Managed community service**: a configurable base URL, capabilities, anonymous
   credentials or a supplied API key, plus optional quota/assets/notification APIs.
3. **Custom authentication**: the host supplies an issuing and/or request-header adapter. It is local code,
   never JavaScript downloaded from capability metadata.

`@threejson/host-kit/js/communityServiceClient.js` supplies a transport with explicit
authentication and no default server. Requests omit cookies, reject redirects and
cannot leave the configured origin/base path. Switching configuration aborts old
requests and removes old credentials/capabilities. HTTP failures do not trigger a
different provider, identity or billing profile.

```js
import { createCommunityServiceClient } from "@threejson/host-kit/js/communityServiceClient.js";
const service = createCommunityServiceClient({
  baseUrl: "https://your-service.example/community",
  authentication: { mode: "anonymous", clientId: "host-owned-random-client-id" }
});
const capabilities = await service.discover();
if (capabilities.features?.quota === true) {
  const quota = await service.requestJson("/v1/quota");
  // The application renders the returned units; unknown quota is not unlimited.
}
// service.configure({ baseUrl: anotherBase, authentication: anotherAuth });
// Old requests/credentials are invalidated even when the new URL is on the same origin.
```

A custom adapter may implement `issue({request,signal}) -> {apiKey}` and/or
`headers({url,method,signal}) -> HeadersInit`. This supports host-owned non-Bearer
authentication without changing Core. The local callback is trusted host code;
servers cannot supply it through JSON. Browser cookies remain omitted. Do not put
a supposedly secret signing constant into public frontend code.

## Version 2 managed service

`GET /v1/capabilities` returns JSON, for example:

```json
{
  "protocolVersion": 2,
  "authentication": { "modes": ["anonymous"] },
  "features": { "chat": true, "quota": true, "textures": false, "models": false },
  "inputModalities": ["text"]
}
```

The document is a declaration, not code or authorization. Omitted features are not
assumed. Existing `inputModalities` and `vision` fields retain their meaning.

Anonymous issuing: `POST /v1/auth/issue` with
`{protocolVersion:2,deviceId,ts,nonce}` returns `{apiKey,expiresAt,...}`. `deviceId`
is an opaque host-supplied client identifier, not proof of a person's identity.
Implementations define admission, anti-abuse and challenge policies; a public HMAC
constant cannot authenticate an official client. The official compatibility adapter
may keep its existing fingerprint and v1 signing flow. A generic server need not.

Subsequent calls use `Authorization: Bearer <apiKey>`:

- `POST /v1/chat/completions`: compatible chat and SSE response; preserve cancellation.
- `GET /v1/quota`: optional device quota; distinguish round and monetary exhaustion.
- Optional texture, model, moderation and notification APIs are capability-gated.

Failures use a non-2xx status and `{error,message,details?}`. Do not automatically
retry a billable request. The application may explicitly retry with its original
idempotency identity. Missing quota is unknown, never zero or unlimited.

## Boundaries and compatibility

- Version 1 remains an explicit compatibility profile during this alpha transition.
- Community does not call `/admin/*`, backend migration or account APIs.
- Cloud account/session/billing/sync endpoints are separate Cloud extensions.
- Official routing/cutover is transparent behind an official URL. Custom servers
  need no official registration, database schema or administrator identity.
- Local chat/scenes never move to a server merely because the backend URL changes.
- Changing hosts must not carry a previous host's token, quota or request context.

Run `node --test --test-isolation=none tools/dev/verify-community-service-client.mjs tools/dev/verify-backend-credential-scope.mjs` for independent
transport conformance tests. This is not a claim of deployed backend parity.
