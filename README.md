# Command Center Web

This repository contains the React web app, the Cloudflare Worker API, the shared tenant control plane and standards engine, and the client API contracts.

| Product | Repository |
| --- | --- |
| Command Center Web and the API | [blastoinc/command-center](https://github.com/blastoinc/command-center) |
| Command Center (desktop) | [blastoinc/command-center-desktop](https://github.com/blastoinc/command-center-desktop) |
| Command Center Mobile, including CarPlay | [blastoinc/command-center-mobile](https://github.com/blastoinc/command-center-mobile) |

The [service spec](spec/service.json) and [localization spec](spec/i18n.json) use BlastoSpec v5. The [v1 API contract](contracts/api-v1.json) describes the existing `/api` routes. Each route lists its method, path, request body and successful response. Resolve JSON Schema references against `$defs` in the same file. Keep this contract and the service route list in sync when changing the API.

## Install

Start with [Install Command Center](docs/install.md). It explains the database choice in plain language: **Hyperdrive with MySQL (recommended)** or **D1**.

| Component | Responsibility |
| --- | --- |
| [Stack installer](https://github.com/blastoinc/stack-installer) | Technical setup of the Blasto stack, in a graphical app or on the command line. Not released yet. |
| [Blasto Node](https://github.com/blastoinc/node-desktop) | Compute and the AI worker on a computer. |
| This repository | The Command Center configuration and the `scripts/setup.mjs` command that writes the database choice. |

The end user should provide at most a domain and should never paste keys. Operators who install without the stack installer should follow [Self-hosting](docs/self-hosting.md). Existing installations keep their current database.

## Review

Use Node 22 for the dependency-free checks.

```sh
node scripts/validate-repo.mjs
node --test shared/test/*.test.js
find shared identity web/src scripts -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;
```

GitHub Actions runs the shared checks and handles dependency installation, web type checking, Vitest and the Vite build.

## Operation

- The Worker serves the React application and routes authenticated requests to one Durable Object per tenant. Tenant state is stored in the configured database. SSE carries refresh signals. Clients fetch a new scoped view on a signal, reconnect and periodically refresh. The home projection includes up to 40 recent turns. Only the most recent turns and a compact prior context enter the assistant request.
- Native clients send a bearer session in `Authorization` and their locale in `Accept-Language`. The browser uses a session cookie through IDENTITY. Only `GET /api/health` and the `/api/auth` sign-in routes accept requests without credentials. If a cookie or authorization header is present, the Worker checks the session there too.
- Help Assistant opens the bundled [English](web/docs/en.md) or [Spanish](web/docs/es.md) guide without a model or API request. Command Center Web uses the saved language first, then Spanish for browsers reporting an `es` locale and English otherwise.
- Tier 0 reads need no confirmation. Tier 1 writes return a revision-checked undo identifier. On CarPlay they require a brief spoken confirmation. Tier 2 always returns scope and impact for review or parks the command on CarPlay. POST /api/confirm consumes the server-issued id once within five minutes. A change to the resource invalidates approval. Review a parked item from a non-driving surface to request a fresh confirmation.
- Each identity carries tenant_id, user_id, role and optional store_ids, team_ids and product_scopes. Owner and admin are account roles. Other roles require at least one store or team. A restricted principal must cover every target on every applicable dimension. A global or multi-location standard is visible only to a principal covering its full scope. Use separate store or team rules to delegate independently. The [role matrix](shared/rbac.js) accepts additional scoped roles from the trusted identity service.
- Standards use immutable scope and product per history. Create another standard to target a different scope. Editing appends a draft. Publication and rollback append new heads. Archive retires a standard while preserving audit history. The editor supports nested conditions, JSON scalar or array operands, and optional examples. Regex patterns have bounded length and complexity. The default telemetry freshness window is five minutes. Exceptions expire on the server clock. Remediation remains queued until the adapter reports fresh compliance.

## Worker configuration

Set the following variables in the deployment environment. Keep bearer secrets in the Worker secret store. The service bindings in [wrangler.toml](web/wrangler.toml) are optional. Remove each unused `[[services]]` block when deploying without that service.

| Variable | Purpose |
| --- | --- |
| `STORAGE_BACKEND` | Tenant database: `hyperdrive`, `d1`, or `cloudflare` for existing Durable Object storage. Use setup to change it. |
| `HYPERDRIVE`, `DB` | Hyperdrive or D1 binding for the selected database. |
| `SSO_CLIENT_ID` | Registered Blasto Core OIDC client ID. Set it to enable bearer verification. |
| `SSO_ISSUER_URL` | Exact HTTPS issuer, default `https://auth.blasto.dev`. Configure an override only alongside the client ID. |
| `ASTRA_MODEL_ID` | Required model pin, `astra-6.3-ultra`. |
| `CORE` | Optional service binding to the Core installation that authenticates the same session cookie or bearer at the application origin. Enable the commented service block in wrangler.toml with the deployed service name. |
| `ASTRA_URL`, `ADAPTERS_URL` | HTTPS base URLs when the corresponding binding is absent. The Worker appends `/turn` or `/dispatch` and rejects redirects. |
| `ASTRA_TOKEN`, `ADAPTERS_TOKEN` | Optional, separate bearer secrets for the respective HTTPS calls. Service bindings take precedence and receive no HTTP secret. |

### Trust & Guardrails

The Worker reads public `GET /api/capabilities` through CORE without credentials. The authenticated Command Center capabilities response exposes an optional `trust_guardrails` block for the caller. Each control requires its v1 flag and the fixed `/api/trust` base. An unbound or older Core keeps the existing interface. A discovery outage hides these controls and blocks guarded remediation until discovery succeeds.

Use a Core session or bearer with `fleet:manage` and complete Core MFA. Configure IDENTITY and Core to resolve the same principal and tenant. The binding receives the original credential, origin and verified surface for Trust calls. There is no shared management credential or user selection header. Fleet records lack the store, team and product dimensions needed for filtering, so only unrestricted owners and administrators can manage them. Core checks installation ownership for global stops. Only owners can issue task leases.

Core owns approvals, UTC spending and usage windows, immutable audit and undo, execution leases, stops and breaker alerts. The web drawer polls open views. Core v1 has no lease listing operation. The drawer verifies leases issued in the current tab, keeps secrets in memory and supports revocation by ID. Existing Command Center resource history and undo remain available separately.

Users with remediation access can simulate an authorized target. The control plane builds a high-risk `standards.remediate` action with the live version, revision, product, target, applicable store and bounded usage. With approvals enabled, local confirmation triggers evaluation. A pending approval returns HTTP 409 and a fresh confirmation bound to the grant. Approve in Core or the queue and explicitly confirm the change. Only an allowed commit with an audit ID can enqueue the remediation. A stale target can still invalidate the change after a reservation. Inspect audit before retrying an uncertain result. Adapters must deduplicate delivery by the original outbox entry ID.

### Blasto Core sessions

Send the ID or access token as `Authorization: Bearer <JWT>`. The Worker reads `/.well-known/openid-configuration` beneath the issuer and requires its issuer and `jwks_uri` to match that issuer and its `/.well-known/jwks.json`. The JWT must identify a signing key by `kid` and use RS256 (at least 2048 bits) or ES256 (P-256).

- Set `iss` to the exact issuer. Include the client ID in `aud`. For multiple audiences, include `azp`. Whenever present, `azp` must equal the client ID. Send `iat`, `exp` and optional `nbf` as Unix seconds. Clock tolerance is 30 seconds.
- Core must issue trusted top-level `tenant_id`, `sub` (user ID), built-in `role` and a `manifest` object for the same tenant. Include `store_ids`, `team_ids` and `product_scopes` as applicable. Reserve `adapter: true` for trusted telemetry services. Provision these claims from server records and prevent users from editing them.
- Only the verified tenant selects the Durable Object. The subject owns undo and private conversations and handoffs, and supplies the audit actor. Audit readers still see authorized resource history.
- A failed Core bearer check returns 401 without retrying IDENTITY. For cookie requests or when both SSO settings are absent, the Worker can use IDENTITY if bound. Without an authentication path it returns 401. Keep IDENTITY for the browser's cookie session and EventSource stream.

### Surface-bound sessions

Every session must be bound to exactly one surface. There is no default surface. The Worker rejects unbound sessions with HTTP 403 and `{"error":"surface_required"}` on all API routes, including reads, writes and `GET /api/sync/stream`. It rejects unknown or conflicting values and ignores `X-Surface`.

At sign-in or session exchange, Blasto Core (`auth.blasto.dev`) signs the top-level `surface` or `cc_surface` claim, or IDENTITY returns a top-level `surface`. The Worker does not mint or exchange sessions.

- The browser uses `web`. IDENTITY must return top-level `surface: 'web'` for browser cookies.
- The desktop app uses `desktop`.
- Command Center Mobile uses `mobile`. When CarPlay connects, the app must obtain a dedicated `carplay` session from the issuer. The issuer must enforce driving state and prevent reuse of less restrictive sessions while connected. When CarPlay disconnects, the app must obtain a new `mobile` session.

### Browser sign-in

The [identity Worker](identity/index.mjs) provides sign-in for Command Center Web. The web Worker forwards `/api/auth/*` to its IDENTITY binding. The first visitor creates the owner account, then signs in with a password. See [Self-hosting](docs/self-hosting.md#browser-sign-in-on-workers) for deployment.

## Integration contracts

Both authentication paths require a verified manifest with tenant_id, increasing revision, products, standards, bots (IDs or categories), package_tier, monthly_allowance, policy, rpm and tpm. Only provisioned pack_turns count for usage_pack. A provisioning webhook can refresh through /api/entitlements/sync with an account service identity.

1. IDENTITY receives the request cookie or authorization header at /session. It must authenticate the user, verify the billing manifest signature and return identity, manifest, surface, optional custom role map and the trusted adapter flag.
2. ASTRA receives /turn with the pinned model_id, stable prefix, scoped context, prompt, locale and max_output_tokens. It returns the same model_id, text, input_tokens, cached_tokens, output_tokens and optionally one proposed tool with kind, action, id and input. Only the control plane can authorize and execute it. Use HTTP 429 for capacity. Monthly billing uses successful turns. The usage pack policy depends on the provisioning service buying and crediting packs. No automatic charge is issued here.
3. ADAPTERS receives /dispatch with the outbox entry and corresponding audit record. Deduplicate on entry.id and acknowledge only after durable receipt. Report telemetry at /api/bots/telemetry and /api/standards/:id/evaluate with an authenticated adapter session. Evaluation takes target_id, observed_at, reachable and data. A scoped target ID must belong to the standard. The adapters own downstream execution, product-specific validation and telemetry cadence.

The documented sub-1.5-second home load, sub-three-second propagation and CarPlay speech latency are targets for connected device and load testing. Snapshot storage and audit growth should be measured against real tenant sizes before rollout.

## Self-hosting and licensing

See [Self-hosting](docs/self-hosting.md) for the native Node 22 server, Docker Compose, storage, SMTP, and local HTTP configuration. Every runtime requires a trusted Admin Ed25519 public key and a successful signed check-in before first use. Configure the Worker before rolling out this release. Suspended tenants receive the [v1 HTTP 402 contract](contracts/api-v1.json#/$defs/LicenseSuspended). Desktop and mobile clients should stop execution and offer the returned renewal link.
