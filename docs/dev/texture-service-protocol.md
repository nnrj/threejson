# Optional texture service HTTP profile

This is a host-level, backend-neutral protocol. It adds no account, administrator,
database, deployment or billing policy to ThreeJSON Core. Providers implement only
the capabilities they advertise; a plain chat-compatible service need not implement it.

Existing endpoints remain:

- `GET /v1/textures/capabilities`: search/generate kinds and persistence modes.
- `POST /v1/textures/search`: query, slots, limit and candidates with provenance.
- `POST /v1/textures/generate`: prompt, kind, slots and count.
- `POST /v1/textures/persist`: candidates, selectedIds and persistence mode.

Optional capability fields:

- `idempotencyRequired: true`: generation requires an `Idempotency-Key` header.
  Preserve a logical operation's key on an explicit retry. A different payload with
  the same key must fail, not generate a second image. A transport failure is not
  permission to retry automatically. CORS must allow the header on declaring services.
- `candidateReceipts: true`: candidate IDs are server-issued, scoped receipts.
  Return them unchanged to persist; the service resolves trusted provenance and
  sources, ignoring client-asserted URLs and licences. Receipts may expire.
- `previewAuthentication: "scoped-ticket"`: runtimeMaps/previewUrl contain opaque,
  short-lived object-specific access. Do not wrap these URLs in a legacy proxy
  URL or append the user's API key. Persist to a declared archive mode when a
  durable scene is required; a preview is not a durable resource.

Responses preserve `state: "partial"` and warnings when only part of a generation
was recovered. Hosts must not present these as fully completed work. Errors retain
structured `details`, including whether a new upstream request was submitted.
Sources, licences, attribution and processing information stay attached to candidates.

`createTextureServiceProvider` in host-kit discovers these capabilities before a
generation. It does not send the new header to legacy services that omit it. Within
one provider instance, retrying the same payload object preserves the generated key;
hosts can supply `context.idempotencyKey` to persist identity across reconstruction.
No request is automatically retried.

The default transport omits browser cookies and rejects redirects. A host needing a
different authentication mechanism may explicitly supply
`requestJson(path, init, context)`; its trusted local adapter owns endpoint, credential
and cancellation policy. No such adapter is downloaded from capability JSON.
The legacy `createTextureProxyUrl` is retained for old services only; server-issued
object/ticket URLs pass through unchanged without adding credentials.

Run `node --test tests/textureServiceTransport.test.mjs` for transport checks against
independent in-memory implementations; these do not prove a production service is available.
