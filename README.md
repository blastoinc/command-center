# Command Center

Command Center, Command Center Mobile (including CarPlay) and Command Center Web share one tenant control plane. The product contracts live in [spec/service.json](spec/service.json) and [spec/i18n.json](spec/i18n.json).

## Review

Use Node 22 for the dependency-free checks.

```sh
node scripts/validate-repo.mjs
node --test shared/test/*.test.js
node --test desktop/test/*.test.js
find shared desktop/src scripts -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;
```

GitHub Actions handles dependency installation, web type checking, Vitest, the Vite build, desktop syntax and unit tests, and Flutter localization, analysis and tests. Native packaging, device testing and live integration checks require the release environments.

## Operation

- The Worker serves the React application and routes authenticated requests to one SQLite-backed Durable Object per tenant. SSE carries refresh signals. Clients fetch a new scoped view on a signal, reconnect and periodically refresh. The home projection includes up to 40 recent turns. Only the most recent turns and a compact prior context enter the assistant request.
- The Electron main process accepts a trusted HTTPS origin through COMMAND_CENTER_URL and a session through COMMAND_CENTER_SESSION from the launching environment. It never forwards the credential to the renderer. An unpackaged build with COMMAND_CENTER_PREVIEW set to 1 uses a separate in-memory example workspace with a local role switcher. Its assistant reports unavailability without a provider. The shortcut is Command or Control + Shift + Space. Alt+A opens an approval for review. Frozen help lives in desktop/docs.
- Flutter uses the HTTPS origin from the COMMAND_CENTER_URL Dart define. The native session channel reads an existing workspace session. The iOS host reads the Keychain service dev.blasto.command.center.session. Android reads the session entry in private workspace preferences. The native sources and app metadata under mobile/ios and mobile/android use runner projects adapted from Flutter SDK templates and require release icons, signing, session provisioning and, on iOS, approval for the appropriate CarPlay entitlement. The phone bridges present local notifications on synchronized events. Remote delivery while terminated needs APNs and Android push service integration.
- Tier 0 reads need no confirmation. Tier 1 writes return a revision-checked undo identifier. On CarPlay they require a brief spoken confirmation. Tier 2 always returns scope and impact for review or parks the command on CarPlay. POST /api/confirm consumes the server-issued id once within five minutes. A change to the resource invalidates approval. Review a parked item from a non-driving surface to request a fresh confirmation.
- Each identity carries tenant_id, user_id, role and optional store_ids, team_ids and product_scopes. Owner and admin are account roles. Other roles require at least one store or team. A restricted principal must cover every target on every applicable dimension. A global or multi-location standard is visible only to a principal covering its full scope. Use separate store or team rules to delegate independently. The [role matrix](shared/rbac.js) accepts additional scoped roles from the trusted identity service.
- Standards use immutable scope and product per history. Create another standard to target a different scope. Editing appends a draft. Publication and rollback append new heads. Archive retires a standard while preserving audit history. The editor supports nested conditions, JSON scalar or array operands, and optional examples. Regex patterns have bounded length and complexity. The default telemetry freshness window is five minutes. Exceptions expire on the server clock. Remediation remains queued until the adapter reports fresh compliance.

## Integration contracts

Production needs the service bindings named in [wrangler.toml](web/wrangler.toml). No vendor endpoints, commercial quotas or credentials are embedded.

1. IDENTITY receives the request cookie or authorization header at /session. It must authenticate the user, verify the billing manifest signature and return identity, manifest, optional custom role map and the trusted adapter flag. The manifest contains tenant_id, increasing revision, products, standards, bots (IDs or categories), package_tier, monthly_allowance, policy, rpm and tpm. Only provisioned pack_turns count for usage_pack. A provisioning webhook can refresh through /api/entitlements/sync with an account service identity. Manifest data always comes from IDENTITY. No client-supplied role or entitlement grants access.
2. ASTRA receives /turn with the pinned model_id, stable prefix, scoped context, prompt, locale and max_output_tokens. It returns the same model_id, text, input_tokens, cached_tokens, output_tokens and optionally one proposed tool with kind, action, id and input. Only the control plane can authorize and execute it. Use HTTP 429 for capacity. Monthly billing uses successful turns. The usage pack policy depends on the provisioning service buying and crediting packs. No automatic charge is issued here.
3. ADAPTERS receives /dispatch with the outbox entry and corresponding audit record. Deduplicate on entry.id and acknowledge only after durable receipt. Report telemetry at /api/bots/telemetry and /api/standards/:id/evaluate with an authenticated adapter session. Evaluation takes target_id, observed_at, reachable and data. A scoped target ID must belong to the standard. The adapters own downstream execution, product-specific validation and telemetry cadence.

The documented sub-1.5-second home load, sub-three-second propagation and CarPlay speech latency are targets for connected device and load testing. Snapshot storage and audit growth should be measured against real tenant sizes before rollout.
