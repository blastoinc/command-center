# Command Center Web

This repository contains the React web app, the Cloudflare Worker API, the shared tenant control plane and standards engine, and the client API contracts.

| Product | Repository |
| --- | --- |
| Command Center Web and the API | [blastoinc/command-center](https://github.com/blastoinc/command-center) |
| Command Center (desktop) | [blastoinc/command-center-desktop](https://github.com/blastoinc/command-center-desktop) |
| Command Center Mobile, including CarPlay | [blastoinc/command-center-mobile](https://github.com/blastoinc/command-center-mobile) |

The [service spec](spec/service.blastospec) and [localization spec](spec/i18n.blastospec) use BlastoSpec v5. Each rule in the service spec has an ID, such as `rbac.core_permissions`. Run `node scripts/contracts.mjs check spec/service.blastospec` after a change. The [v1 API contract](contracts/api-v1.json) describes the existing `/api` routes. Each route lists its method, path, request body and successful response. Resolve JSON Schema references against `$defs` in the same file. Keep this contract and the service route list in sync when changing the API.

## Install

Start with [Install Command Center](docs/install.md). The installer uses Hyperdrive with MySQL.

| Component | Responsibility |
| --- | --- |
| [Stack installer](https://github.com/blastoinc/stack-installer) | Technical setup of the Blasto stack, in a graphical app or on the command line. Not released yet. |
| [Blasto Node](https://github.com/blastoinc/node-desktop) | Compute and the AI worker on a computer. |
| This repository | The Command Center configuration and the `scripts/setup.mjs` command that writes the database settings. |

The end user should provide at most a domain and should never paste keys. Operators who install without the stack installer should follow [Self-hosting](docs/self-hosting.md). Existing installations keep their current database.

## Review

Use Node 22 for the dependency-free checks.

```sh
node scripts/validate-repo.mjs
node --test shared/test/*.test.js
find shared web/src scripts -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;
```

GitHub Actions runs the shared checks and handles dependency installation, web type checking, Vitest and the Vite build.

### Blasto Worker router

The Worker and native server use `web/generated/blasto/program.wasm` for routing and every other rule, from sign-in and licensing to permissions, standards and replies. `web/generated/blasto/profile/program.wasm` handles profile routes and theme preferences. `web/generated/blasto/services` contacts other services, such as Blasto Core, Blasto Admin, the tenant database, the mail server and S3 storage. Its host files come from the compiler. The TypeScript in `web/worker` and the JavaScript in `shared` only do I/O and pass facts to these modules. CI and Wrangler can use all release modules without Rust. To change a rule, install Rust with the `wasm32-wasip1` target and build Blasto from commit `3d97e636b7e25c38d2348029808e4ab72ba5d418` of blastoinc/blasto. No release has the features it needs yet. Set `BLASTO_BIN` to select a compiler outside your PATH.

```sh
cd web
npm install
npm run test:blasto
npm run build:blasto
npm test
npm run build
npx wrangler dev --local
```

`test:blasto` runs native and WASI tests. When changing `web/blasto/`, rebuild and include the corresponding release module and `SHA256SUMS`. For a local smoke test, request `GET /api/health` at the address Wrangler prints.

## Operation

- The Worker serves the React application and routes authenticated requests to one Durable Object per tenant. Tenant state is stored in the configured database. SSE carries refresh signals. Clients fetch a new scoped view on a signal, reconnect and periodically refresh. Command Center Web requests the home while it checks the session, reads again after each signal, after 90 seconds beside a working stream and after 30 seconds without one. A hidden tab closes its stream and stops reading until someone returns to it. The home projection includes up to 40 recent turns. Only the most recent turns and a compact prior context enter the assistant request.
- Browsers keep files below `/assets/` for a year, because the build names each one after its content, and check icons again after five minutes. Pages and API answers are never stored. The rule is `fileCache` in [adapters.blasto](web/blasto/adapters.blasto), and [web/public/_headers](web/public/_headers) applies it on Cloudflare.
- Native clients send a bearer session in `Authorization` and their locale in `Accept-Language`. The browser uses a session cookie that the Worker checks with Blasto Core. Only `GET /api/health` and the `/api/auth` sign-in routes accept requests without credentials. If a cookie or authorization header is present, the Worker checks the session there too.
- Help Assistant opens the bundled [English](web/docs/en.md) or [Spanish](web/docs/es.md) guide without a model or API request. Command Center Web uses the saved language first, then Spanish for browsers reporting an `es` locale and English otherwise. Chief of Staff replies and history, the Help guide, and bug or feature descriptions that contain Markdown are rendered as Markdown after raw HTML is escaped. Links are clickable only for `http`, `https` and `mailto`.
- `GET` and `PUT /api/profile/theme` relay `theme_preference` (`system`, `light` or `dark`) to the Blasto Core profile of the signed-in person. The route holds no tenant data, so it also works while a license is suspended. If Core does not support it, `synced` is `false` and the choice stays in the browser. The shared theme, buttons and navigation come from [web/src/blasto-ui](web/src/blasto-ui), an unmodified copy whose hashes are recorded in [spec/service.blastospec](spec/service.blastospec).
- Tier 0 reads need no confirmation. Tier 1 writes return a revision-checked undo identifier. On CarPlay they require a brief spoken confirmation. Tier 2 always returns scope and impact for review or parks the command on CarPlay. POST /api/confirm consumes the server-issued id once within five minutes. A change to the resource invalidates approval. Review a parked item from a non-driving surface to request a fresh confirmation.
- Each identity carries tenant_id, user_id, role and optional store_ids, team_ids and product_scopes. Owner and admin are account roles. Other roles require at least one store or team. A restricted principal must cover every target on every applicable dimension. A global or multi-location standard is visible only to a principal covering its full scope. Use separate store or team rules to delegate independently. The [role matrix](web/blasto/access.blasto) accepts additional scoped roles from the trusted identity service. When Core sends `permissions`, they replace those of the role. See [Browser sign-in](docs/self-hosting.md#browser-sign-in).
- Standards use immutable scope and product per history. Create another standard to target a different group. Editing appends a draft. Publication and rollback append new heads. Archive retires a standard while preserving audit history. The editor writes each new rule as a sentence and can start from an example. Saving a draft keeps an existing nested rule tree and unchanged operand values. Regex patterns have bounded length and complexity. The default telemetry freshness window is five minutes. Exceptions expire on the server clock. Remediation remains queued until the adapter reports fresh compliance.

### Memory

Open **Memory** to turn automatic learning on or off, add a note, edit it in place or confirm that Blasto should forget it. Personal memory is private. The Company tab appears for teams and workspaces with company entries. Everyone can read and export approved company memories. Owners and admins can also manage them, unless Core removed their administration permission. **Clear all** applies only to the current scope.

Open **Advanced** for filters, pins, forgotten memories, JSON or Markdown exports, and sync status for Core, Vibe, Bots and Pulse. Admins can configure peers here and manage required rules, automatic company learning and suggestions in Company memory.

The [System Context API](contracts/api-v1.json) uses `api_version` `2026-12-22`. `GET /api/context/system` defaults to personal entries. Use `?scope=global` for company entries or `?scope=all` for both. To connect Core as the hub, an owner or admin sets `peers.core_url` and `peer_tokens.core_token` with `PUT /api/context/system/settings`. Vibe, Bots and Pulse use the same key pattern. `GET /api/context/system/settings` returns token presence in `peer_auth`. Send an empty token to remove it.

Use separate peer credentials for each tenant. Outbound sync requires HTTPS and a token. Set `CORE_URL`, `VIBE_URL`, `BOTS_URL` and `PULSE_URL` in the deployment to restrict each destination to a trusted origin. A signed-in user's `POST /api/context/system/sync` with `{"peer":"all"}` sends both scopes. An incoming peer token can push updates for a Core subject but cannot retrieve that person's entries. Send `org_id` to address the receiving tenant, including for personal pushes to tenants other than `default`.

Choose **Import** to paste memories or upload text, Markdown, JSON, Cursor rules or a ChatGPT or Claude export. Review the categories and check the entries to keep. The preview expires after 30 minutes. Blasto screens each entry again after editing. The importer skips credentials, leaves duplicate and forgotten entries unchecked and flags contact details in Company imports.

Clients call `POST /api/context/system/import/preview` with JSON text (up to 1 MiB) or a multipart file (up to 20 MiB). A ZIP may contain up to 2,000 entries and 50 MiB unpacked. Send the returned `preview_id`, matching `scope` and checked `items` to `POST /api/context/system/import/commit`. Each item identifies its zero-based `index` or `candidate_id` and may include revised `content` and `category`. Successful commits consume the preview and sync that scope unless `sync` is false. Previews can contain up to 512 candidates within the program budget.

Command Center reserves enough space in the Wasm bridge to compare the two local stores with an incoming snapshot. A write that would exceed the store budget returns HTTP 413 before it saves any entries. Writes leave some room, so a full store can still be cleared.

## Worker configuration

Set the following variables in the deployment environment. Keep bearer secrets in the Worker secret store. The service bindings in [wrangler.toml](web/wrangler.toml) are optional. Remove each unused `[[services]]` block when deploying without that service.

| Variable | Purpose |
| --- | --- |
| `STORAGE_BACKEND` | Tenant database: `hyperdrive`, `d1`, or `cloudflare` for existing Durable Object storage. Use setup to change it. |
| `HYPERDRIVE`, `DB` | Hyperdrive or D1 binding for the selected database. |
| `CORE_SSO_URL` | Public HTTPS origin of Blasto Core, which is also its token issuer. `SSO_ISSUER_URL` is used if this is absent. |
| `CORE_SSO_CLIENT_ID` | Client ID registered in Core for the `command_center` app. Falls back to `SSO_CLIENT_ID`, then `command-center`. |
| `CORE_SSO_CLIENT_SECRET` | Client secret from Core. Together with the URL it enables browser sign-in. It also signs the session cookie, so rotating it signs browsers out. |
| `SSO_CLIENT_ID` | Optional. One more client ID accepted for bearer tokens, in addition to `CORE_SSO_CLIENT_ID`, `command-center-desktop` and `command-center-mobile`. |
| `SSO_ISSUER_URL` | Exact HTTPS issuer when `CORE_SSO_URL` is absent, default `https://auth.blasto.dev`. Configure an override only alongside the client ID. |
| `TURNSTILE_SITE_KEY` | Optional public Turnstile site key. Leave unset with `TURNSTILE_SECRET_KEY` to disable Turnstile. |
| `TURNSTILE_SECRET_KEY` | Optional Turnstile secret. Store it as a Worker secret, never in source. Both keys, or `TURNSTILE_REQUIRED=true`, enforce Turnstile on `POST /api/auth/login`. A partial configuration fails closed. |
| `TURNSTILE_REQUIRED` | Optional. Set to `true` to require Turnstile even before both keys are present. Incomplete keys then refuse password login. |
| `LICENSE_TENANT_ID` | Optional tenant in the signed license, for a single-tenant installation. Without it, the tenant of each session must match the license. |
| `ASTRA_MODEL_ID` | Required model pin, `astra-6.3-ultra`. |
| `CORE` | Optional service binding to Core. With `CORE_SSO_URL` set, token, introspection, revocation and key requests use it instead of HTTPS. It also enables Trust & Guardrails. Enable the commented service block in wrangler.toml with the deployed service name. |
| `ASTRA_URL`, `ADAPTERS_URL` | HTTPS base URLs when the corresponding binding is absent. The Worker appends `/turn` or `/dispatch` and rejects redirects. Leave ASTRA unset to use the AI in Blasto Core. |
| `ASTRA_TOKEN`, `ADAPTERS_TOKEN` | Optional, separate bearer secrets for the respective HTTPS calls. Service bindings take precedence and receive no HTTP secret. |

### Trust & Guardrails

The Worker reads public `GET /api/capabilities` through CORE without credentials. The authenticated Command Center capabilities response exposes an optional `trust_guardrails` block for the caller. Each control requires its v1 flag and the fixed `/api/trust` base. An unbound or older Core keeps the existing interface. A discovery outage hides these controls and blocks guarded remediation until discovery succeeds.

Use a Core session or bearer with `fleet:manage` and complete Core MFA. Core must resolve the caller's own credential to the same principal and tenant. The `/api` routes of Core do not currently accept the `cc_session` cookie or the tokens it issues to apps, so it refuses Trust calls from those sessions. Leave CORE unbound until Core accepts them if you need remediation in the browser. The binding receives the original credential, origin and verified surface for Trust calls. There is no shared management credential or user selection header. Fleet records lack the store, team and product dimensions needed for filtering, so only unrestricted owners and administrators can manage them. Core checks installation ownership for global stops. Only owners can issue task leases.

Core owns approvals, UTC spending and usage windows, immutable audit and undo, execution grants, stops and automatic pauses. Command Center Web shows Approvals and one Emergency stop, and links to Trust in Blasto Core for the rest. Existing Command Center resource history and undo remain available separately.

Users with remediation access can apply an authorized target. The control plane builds a high-risk `standards.remediate` action with the live version, revision, product, target, applicable store and bounded usage. With approvals enabled, local confirmation triggers evaluation. A pending approval returns HTTP 409 and a fresh confirmation bound to the grant. Approve in Core or the queue and explicitly confirm the change. Only an allowed commit with an audit ID can enqueue the remediation. A stale target can still invalidate the change after a reservation. Inspect audit before retrying an uncertain result. Adapters must deduplicate delivery by the original outbox entry ID.

### Blasto Core sessions

Send the ID or access token as `Authorization: Bearer <JWT>`. The Worker reads `/.well-known/openid-configuration` beneath the issuer and requires its issuer and `jwks_uri` to match that issuer and its `/.well-known/jwks.json`. The JWT must identify a signing key by `kid` and use RS256 (at least 2048 bits) or ES256 (P-256).

- Set `iss` to the exact issuer. Include an accepted client ID in `aud`: `command-center-desktop`, `command-center-mobile`, `CORE_SSO_CLIENT_ID` or `SSO_CLIENT_ID`. The desktop and mobile IDs need no configuration here. For multiple audiences, include `azp`. Whenever present, `azp` must equal that client ID. Send `iat`, `exp` and optional `nbf` as Unix seconds. Clock tolerance is 30 seconds.
- Core must issue trusted top-level `tenant_id`, `sub` (user ID), built-in `role` and a `manifest` object for the same tenant. Include `store_ids`, `team_ids` and `product_scopes` as applicable. Reserve `adapter: true` for trusted telemetry services. Provision these claims from server records and prevent users from editing them.
- Only the verified tenant selects the Durable Object. The subject owns undo and private conversations and handoffs, and supplies the audit actor. Audit readers still see authorized resource history.
- A failed Core bearer check returns 401 without another attempt. With browser sign-in configured, cookies are checked only with Core. Otherwise an existing deployment can keep a custom IDENTITY binding (IDENTITY_URL on Node) that authenticates `GET /session`. Without an authentication path the Worker returns 401.

### Surface-bound sessions

Every session must be bound to exactly one surface. There is no default surface. The Worker rejects unbound sessions with HTTP 403 and `{"error":"surface_required"}` on all API routes, including reads, writes and `GET /api/sync/stream`. It rejects unknown or conflicting values and ignores `X-Surface`.

At sign-in or session exchange, Blasto Core signs the top-level `surface` or `cc_surface` claim and returns `surface` from introspection. A custom IDENTITY service must return a top-level `surface`. The Worker does not mint or exchange sessions.

- The browser uses `web`.
- The desktop app uses `desktop`.
- Command Center Mobile uses `mobile`. When CarPlay connects, the app must obtain a dedicated `carplay` session from the issuer. The issuer must enforce driving state and prevent reuse of less restrictive sessions while connected. When CarPlay disconnects, the app must obtain a new `mobile` session.

### Browser sign-in

Blasto Core is the only account store. `GET /api/auth/sso/login` starts an authorization code flow with PKCE and the callback sets the HttpOnly `cc_session` cookie. It holds the Core session ID, its expiry and an HMAC. The Worker checks the session and the current `command_center` role with Core `/introspect` and keeps the answer in memory for up to 15 seconds. If Core is unavailable, browser sessions are refused.

When the browser opens Command Center Web, it first reads `GET /api/auth/session`. A valid `cc_session` loads the app and never shows the sign-in card. If there is no local session, the page starts a silent Core check with `GET /api/auth/sso/login?prompt=none`. Core completes that check when its own session is still active. After an explicit sign-out, a failed sign-in, or a silent check that did not create a session, Command Center Web shows the Sign in with Blasto Core card.

When a silent check finds no Core session, the callback sets the `blasto_sso_cooldown` cookie for 90 seconds. Until it expires, `GET /api/auth/session` returns `sso_silent_check: false` and the page does not redirect again. The cookie is never set before the check returns, and a successful sign-in clears it.

Sign-out revokes the Core session and then opens Core `/logout`, which signs the user out of every app. Core also reports ended sessions to `/api/auth/sso/backchannel-logout`. Existing clients can still post a username or email and password to `/api/auth/login`, which passes them to Core. When Turnstile is configured, that password route also requires a valid `cf-turnstile-response`. Browser PKCE sign-in and bearer tokens are unchanged. See [Self-hosting](docs/self-hosting.md#browser-sign-in) for setup.

Core can allow or deny individual `command_center` permissions. The Worker reports these in `/api/auth/session` but authorizes resources by role and scope. To restrict someone, change their role in Core.

## Integration contracts

Both authentication paths require a verified manifest with tenant_id, increasing revision, products, standards, bots (IDs or categories), package_tier, monthly_allowance, policy, rpm and tpm. Only provisioned pack_turns count for usage_pack. A provisioning webhook can refresh through /api/entitlements/sync with an account service identity.

1. An optional custom IDENTITY service receives the request cookie or authorization header at /session. It must authenticate the user, verify the billing manifest signature and return identity, manifest, surface, optional custom role map and the trusted adapter flag.
2. ASTRA receives /turn with the pinned model_id, stable prefix, scoped context, prompt, locale and max_output_tokens. It returns the same model_id, text, input_tokens, cached_tokens, output_tokens and optionally one proposed tool with kind, action, id and input. Only the control plane can authorize and execute it. Use HTTP 429 for capacity. Monthly billing uses successful turns. The usage pack policy depends on the provisioning service buying and crediting packs. No automatic charge is issued here. Without an ASTRA binding or `ASTRA_URL`, the same request goes to Blasto Core at `POST /api/v1/ai/route` with `api_version` and `task: "command_center.turn"`. This needs browser sign-in through Core, a Core version with that route and an OpenAI key in Core. The Worker proves `CORE_SSO_CLIENT_SECRET` with HTTP Basic and names the person's Core session in `X-Blasto-Session`. Core charges and audits that person.
3. ADAPTERS receives /dispatch with the outbox entry and corresponding audit record. Deduplicate on entry.id and acknowledge only after durable receipt. Report telemetry at /api/bots/telemetry and /api/standards/:id/evaluate with an authenticated adapter session. Evaluation takes target_id, observed_at, reachable and data. A scoped target ID must belong to the standard. The adapters own downstream execution, product-specific validation and telemetry cadence.

The documented sub-1.5-second home load, sub-three-second propagation and CarPlay speech latency are targets for connected device and load testing. Snapshot storage and audit growth should be measured against real tenant sizes before rollout.

## Self-hosting and licensing

See [Self-hosting](docs/self-hosting.md) for the native Node 22 server, Docker Compose, storage, SMTP, and local HTTP configuration. Every runtime requires a trusted Admin Ed25519 public key and a successful signed check-in before first use. Configure the Worker before rolling out this release. Suspended tenants receive the [v1 HTTP 402 contract](contracts/api-v1.json#/$defs/LicenseSuspended). Desktop and mobile clients should stop execution and offer the returned renewal link.
