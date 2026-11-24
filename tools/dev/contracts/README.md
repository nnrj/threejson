# Community HTTP conformance

`verifyCommunityService({request, origin, requiredFeatures})` runs the same generic
HTTP checks against any implementation. `request(path, init)` is an injected fetch
adapter; no official address, private account API, database or backend library is used.

Only run it against an isolated service with a synthetic AI provider. It creates an
anonymous credential, queries optional APIs and makes two chat requests. There is no
production discovery, automatic fallback or paid-provider invocation in this directory.

Checks cover version/capability declarations, issuing/replay, quota units, bearer
moderation, notifications, optional asset declarations, CORS, chat and terminal SSE
completion. Optional APIs are tested only when declared. Provider-specific generation,
licensing, accounting concurrency and deployment acceptance need their own tests.

Run the independent fixture and negative contract checks:

```sh
node --test --test-isolation=none tools/dev/verify-community-backend-contract.mjs
```

The fixture is intentionally independent of all product implementations. No account,
administration, migration or billing implementation belongs in ThreeJSON Core.
