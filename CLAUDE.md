# Command Center

This repository contains Command Center Web, the Cloudflare Worker API, the shared control plane and engine, and the client contracts. The rules of all three live in web/blasto. Command Center lives in `blastoinc/command-center-desktop`. Command Center Mobile and its CarPlay integration live in `blastoinc/command-center-mobile`.

Follow AGENTS.md, README.md, the BlastoSpec v5 files spec/service.blastospec and spec/i18n.blastospec, and the API contract in contracts/api-v1.json. Keep deterministic work independent of Astra. Treat the three official app names as literals in all locales.

Keep the Worker and native server on the same Tenant handler. Keep Node imports out of the Worker bundle. Command Center is free. Never add a license, plan, trial or check-in, and never send a request to a host that Blasto runs, except to the default SSO_ISSUER_URL when the operator turns on bearer sign-in without naming an issuer. Ignore settings and tables that older versions used for licenses, and leave those tables in place. Publish the Docker image to `ghcr.io/blastoinc/command-center` only with the manual workflow in .github/workflows/release-image.yml. Keep contracts/api-v1.json, spec/service.blastospec, both catalogs and docs/self-hosting.md aligned.

Blasto Core is the only account store. Keep browser sign-in in web/worker/core-sso.ts aligned with cloudflare/src/idp.ts in blastoinc/core. Check cookies with Core introspection, fail closed when Core is unavailable and never store or log passwords, tokens or session IDs. Permissions from Core replace those of the role. Keep their mapping in web/blasto/access.blasto aligned with rbac.core_permissions in spec/service.blastospec, and refuse sessions that resolve to none. Bearer checks always accept the Core client IDs command-center-desktop and command-center-mobile next to CORE_SSO_CLIENT_ID and SSO_CLIENT_ID. Keep nativeClientIds in web/blasto/identity.blasto aligned with authentication.native_client_ids in spec/service.blastospec. Do not accept them for logout tokens or browser sign-in.

Distribute compiled output only. The Cloudflare Worker, web frontend and Docker image must be minified and must never contain raw application source, source maps or source map references. Keep `minify = true` and `upload_source_maps = false` in web/wrangler.toml, `sourcemap: false` in web/vite.config.ts, and only `dist` and `server.mjs` in the Docker runtime stage. CI enforces this with scripts/verify-compiled.mjs.

For Trust & Guardrails, follow the v1 contract in blastoinc/core (spec/trust-guardrails.blasto.blastospec). Preserve legacy behavior when discovery lacks support. Keep fleet authorization and remediation gates in web/blasto/trust.blasto, use the caller's Core session and localize error codes in both catalogs. Never expose credentials to models or include them in persisted state.

## Language Requirement (Blasto Only)
All Cloudflare Worker application logic in this repository must stay written in the **Blasto programming language** (`web/blasto/*.blasto` source files compiled to `web/generated/blasto/program.wasm`). Do not rewrite or regress Worker business logic back into TypeScript or JavaScript; keep TypeScript/JavaScript strictly limited to the minimal Cloudflare Worker / WASI runtime bridge and build/test tooling.

- Put every rule in `web/blasto/`: routing, sign-in, sessions, cookies, claims, permissions, entitlements, standards, trust and remediation gates, limits, error codes, replies and headers.
- `web/worker/` holds only I/O: WebCrypto, `fetch`, bindings, storage, mail, streams and timers. The files in `shared/` only pass facts to the program and apply its answers. `shared/blasto.js` runs it.
- List the shape of every answer in `shared/answers.js`. A trap, invalid JSON or any other shape must refuse the request with 503. Never treat a missing or unexpected answer as allowed.
- Pass a password, token, session ID or secret to the program only as a fact such as "set", never as its value.
- After a change, run `npm run test:blasto` and `npm run build:blasto` in `web/`, then include every changed file in `web/generated/blasto`. The `services` program contacts other services. Pass its passwords and keys only in the env of `call` in `web/worker/services.ts`. Keep `worker_router` in spec/service.blastospec aligned.
