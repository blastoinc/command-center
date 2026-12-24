# Command Center engineering

This repository owns Command Center Web, the Cloudflare Worker API, the shared control plane and engine, and the API contracts. Command Center lives in `blastoinc/command-center-desktop`. Command Center Mobile, including CarPlay, lives in `blastoinc/command-center-mobile`. Keep `contracts/api-v1.json` in sync with the Worker, shared code and `spec/service.blastospec`.

Keep authorization and action classification in the shared control plane. Never accept tenant, role, consent or model selection from a model response. Changes to resource visibility require tests across tenant, store, team, product, audit, conversation and handoff boundaries.

Discover Core Trust & Guardrails v1 through the optional CORE binding. Gate each operation by its flag and the verified session. Keep the Core principal and bound surface intact. Never log or persist lease tokens. Simulations must leave approvals, usage, audit and the outbox unchanged. Recheck remediation scope and revision before dispatch and never automatically retry a commit.

Use Node 22. Run the validator and dependency-free Node suites documented in README.md. Leave dependency installs, browser tests and full builds to CI. Follow `spec/i18n.blastospec` and preserve both catalogs with formal Spanish and matching placeholders. Keep credentials out of source, fixtures and logs.

Keep the Worker and native server on the same Tenant handler. Keep Node imports out of the Worker bundle. Require Ed25519 licensing on all deployments, including local HTTP and alarm dispatch. LICENSE_TENANT_ID, when set, replaces the session tenant in license checks only. Preserve snapshots, audit and pending work on suspension. Keep the v1 billing envelope, shared/license.js, spec/service.blastospec, both catalogs and docs/self-hosting.md aligned. Use generated test keys.

Blasto Core is the only account store. Keep browser sign-in in web/worker/core-sso.ts aligned with cloudflare/src/idp.ts in blastoinc/core. Check cookies with Core introspection, fail closed when Core is unavailable and never store or log passwords, tokens or session IDs. Permissions from Core replace those of the role. Keep their mapping in shared/rbac.js aligned with rbac.core_permissions in spec/service.blastospec, and refuse sessions that resolve to none. Bearer checks always accept the Core client IDs command-center-desktop and command-center-mobile next to CORE_SSO_CLIENT_ID and SSO_CLIENT_ID. Keep nativeClients in web/worker/sso.ts aligned with authentication.native_client_ids in spec/service.blastospec. Do not accept them for logout tokens or browser sign-in.

Distribute compiled output only. The Cloudflare Worker, web frontend and Docker image must be minified and must never contain raw application source, source maps or source map references. Keep `minify = true` and `upload_source_maps = false` in web/wrangler.toml, `sourcemap: false` in web/vite.config.ts, and only `dist` and `server.mjs` in the Docker runtime stage. CI enforces this with scripts/verify-compiled.mjs.

## Core safety

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. Clients should show the reason returned with `safety_blocked` and display the supportive S4 `safe_response` with its crisis resources when present.

## Language Requirement (Blasto Only)
All Cloudflare Worker application logic in this repository must stay written in the **Blasto programming language** (`.blasto` source files compiled to `program.wasm`). Do not rewrite or regress Worker business logic back into TypeScript or JavaScript; keep TypeScript/JavaScript strictly limited to the minimal Cloudflare Worker / WASI runtime bridge and build/test tooling.
