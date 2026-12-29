# Self-hosting Command Center Web

This page is for operators and installer developers. If you only want to use Command Center, read [Install Command Center](install.md).

The [stack installer](https://github.com/blastoinc/stack-installer) is intended to handle the steps on this page. It has not been released yet, so operators must complete them manually. [Blasto Node](https://github.com/blastoinc/node-desktop) sets up compute and the AI worker separately.

## Before rollout

Confirm that Blasto Admin supports the check-in protocol below and obtain the base64url-encoded SPKI DER Ed25519 public key through a trusted channel. This repository contains the client side only. An incompatible endpoint or missing key will lock tenant access. Back up storage before deploying. Configure the same key and Admin origin on existing Workers. Durable Objects retain their existing snapshot and audit tables.

Copy [.env.example](../.env.example) to a private .env file. Set BLASTO_LICENSE_KEY (the secret issued by Admin), LICENSE_ED25519_PUBLIC_KEY, CORE_SSO_URL and CORE_SSO_CLIENT_SECRET, as described in [Browser sign-in](#browser-sign-in). Bearer tokens that Core issues to the desktop and mobile apps (`command-center-desktop` and `command-center-mobile`) are accepted without further settings. For one more bearer client with its own client ID, also set SSO_CLIENT_ID. An existing deployment without Core sign-in can keep IDENTITY_URL, an HTTPS origin serving GET /session using the browser cookie or Authorization header. See the [authentication and model settings](../README.md) for required claims, surface binding, ASTRA_URL and ADAPTERS_URL.

## Browser sign-in

People sign in with their Blasto Core account. Command Center stores no passwords or accounts.

1. As a Core owner or administrator, register the app with `POST /api/admin/sso/clients`. Core returns `client_secret` once.

   ```json
   {
     "client_id": "command-center",
     "app": "command_center",
     "name": "Command Center Web",
     "redirect_uris": ["https://command.example.com/api/auth/sso/callback"],
     "post_logout_redirect_uris": ["https://command.example.com/"],
     "backchannel_logout_uri": "https://command.example.com/api/auth/sso/backchannel-logout"
   }
   ```

2. Set CORE_SSO_URL to the public HTTPS origin of Core. Set CORE_SSO_CLIENT_SECRET as a Worker secret, or in the private .env file on Node. Set CORE_SSO_CLIENT_ID if the ID is not `command-center`. Failed browser sign-in returns to the Command Center Web sign-in card with a visible error. A valid `cc_session` opens the app immediately. Without that cookie, Command Center Web asks Core with `prompt=none` and shows the sign-in card if that silent check does not create a session. It then waits 90 seconds before it asks again on a new page load.
   Turnstile on legacy `POST /api/auth/login` is optional. Leave TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY empty to disable it. To enable it, set both keys. Store TURNSTILE_SECRET_KEY as a Worker secret, or in the private .env file on Node. Do not commit either value. Set TURNSTILE_REQUIRED=true only when password login must refuse requests until both keys are present. Clients that still post a password must send `cf-turnstile-response` from a Turnstile widget with action `login`. Browser sign-in through Core `/authorize` and bearer tokens do not use this check.
3. In Core, give each person a `command_center` role. Core owners already have access. Set `tenant_id` in the scopes of `apps.command_center` to the tenant in the signed license. Core sends `default` without it, and a tenant that differs from the license results in HTTP 402. For a single-tenant installation you can set LICENSE_TENANT_ID to the licensed tenant instead.
4. List `store_ids` or `team_ids` for managers, operators and viewers. A manager needs at least one store. Command Center refuses `*`, so these people cannot sign in without a list. Owners and administrators need none.
5. If both Workers run in the same Cloudflare account, bind Core as CORE in web/wrangler.toml to keep these requests off the public network. Read [Trust & Guardrails](../README.md#trust--guardrails) first, because the binding also enables those controls.

Allow and deny lists in Core apply to each person and take precedence over the role, including for owners and administrators:

| Core permission | Allows in Command Center |
| --- | --- |
| `command_center:read` | View bots, standards, attention items and entitlements, and ask for tier 0 work |
| `command_center:operate` | Act on attention items, direct and pause bots, and ask for tier 1 work |
| `command_center:manage` | Approve bots, manage standards, read the audit history and ask for tier 2 work |
| `command_center:admin` | Manage access and entitlements (`rbac:manage`) |

No permission includes another. You can also allow a single name from the [role matrix](../web/blasto/access.blasto), such as `audit:read`. To deny one, deny the `command_center:` permission that contains it and allow the others by name. A person with no permission left cannot sign in.

An ended session, changed role or changed permission takes effect in the browser within 15 seconds. Core access tokens held by native clients last up to five minutes.

If you deployed the earlier identity Worker, delete it after you switch and remove its IDENTITY binding. Its owner account is not moved to Core.

## Chief of Staff AI

The Chief of Staff uses the AI in Blasto Core when browser sign-in is set up and neither an ASTRA binding nor ASTRA_URL is configured. Command Center holds no AI key. Update Core to a version with `POST /api/v1/ai/route`, then add an OpenAI key in Core under Connections & Secrets or set OPENAI_API_KEY there. Core uses the person's own key first and applies their Trust limits. Without a key, the Chief of Staff reports that it is unavailable and everything else keeps working.

## Database

Setup uses Hyperdrive with MySQL on Workers and MySQL on Node or Docker. Command Center screens do not ask for a database.

From a checkout, run setup with Node 22:

```sh
node scripts/setup.mjs
```

Setup asks where Command Center Web will run. It edits web/wrangler.toml for Workers or .env for Node and Docker. It does not create resources, copy data or deploy. Operators can still pass `--database` for an existing D1, SQLite or PostgreSQL installation.

| Runtime | Option | STORAGE_BACKEND | Other configuration |
| --- | --- | --- | --- |
| Workers | Hyperdrive with MySQL (recommended) | `hyperdrive` | `[[hyperdrive]]` with `binding = "HYPERDRIVE"` and `id`, `main = "worker/hyperdrive.ts"`, `nodejs_compat` in `compatibility_flags` |
| Workers | D1 | `d1` | `[[d1_databases]]` with `binding = "DB"`, `database_name` and `database_id`, `main = "worker/index.ts"` |
| Node or Docker | MySQL (recommended) | `mysql` | `DATABASE_URL` |
| Node or Docker | SQLite | `sqlite` | `SQLITE_PATH` |
| Node or Docker | PostgreSQL | `postgres` | `DATABASE_URL` |

Hyperdrive with MySQL is recommended because it is more reliable than D1. D1 suits many installations and needs no database server. Hyperdrive and D1 are Cloudflare bindings, so they are not available on Node or Docker.

Workers also need `fetch_redirect_error` in `compatibility_flags`. Without it authenticated requests return HTTP 400. Setup adds each flag unless `compatibility_date` already enables it: 2026-08-04 for `nodejs_compat` and 2026-12-22 for `fetch_redirect_error`.

For a scripted setup, pass the answers as options:

```sh
node scripts/setup.mjs --runtime cloudflare --database hyperdrive --id "$HYPERDRIVE_ID"
node scripts/setup.mjs --runtime cloudflare --database d1 --id "$D1_DATABASE_ID"
node scripts/setup.mjs --runtime node --database mysql
```

Use `--file` for another configuration file and `--locale es` for Spanish prompts. Setup changes only the top-level Wrangler environment.

Create the Workers resource before you enter its ID:

```sh
npx wrangler hyperdrive create command-center --connection-string="$MYSQL_URL" --caching-disabled
npx wrangler d1 create command-center
```

Hyperdrive caches reads by default. **Keep caching disabled for this configuration.** Cached tenant state causes stale views and rejected writes. For an existing configuration, run `npx wrangler hyperdrive update <id> --caching-disabled`.

### Requirements for installers

An installer should ask the end user only for a domain when needed. It must handle the database and the rest without asking the user to paste keys:

1. Create the database resource. For Hyperdrive, disable caching.
2. Run `scripts/setup.mjs` with `--runtime`, `--database` and, on Workers, `--id`. Setup never accepts a connection string or another secret.
3. Set the license key, the trusted Admin public key and the Core settings described in [Browser sign-in](#browser-sign-in). On Workers, store secrets in the Worker secret store. On Node, keep them in a private .env file. On Node with MySQL or PostgreSQL, also set DATABASE_URL.
4. Keep secrets out of command output and logs.
5. For an existing installation, keep the current STORAGE_BACKEND unless the user asks to change it. Follow [Change the database of an existing installation](#change-the-database-of-an-existing-installation).

## Deployment

* For a private Docker Hub image, authenticate to the registry, set COMMAND_CENTER_IMAGE to the approved image tag or digest, then use `docker compose pull` and `docker compose up -d --no-build`. To build from a checkout in CI, use `docker compose up -d --build --pull never` with the base image available. The service publishes port 8080 on loopback. Preserve the named /data volume. Never distribute the build stage. Minification and disabled source maps reduce exposure, but executable JavaScript remains inspectable.
* For native deployment, use Node 22.13 or newer in the 22 series. In CI, use the web dependencies and the Vite and esbuild commands in the Dockerfile. Deploy server.mjs and dist together. Run `node --env-file=.env server.mjs` from their directory as an unprivileged user. Set SQLITE_PATH and OBJECT_PATH to writable directories. Postgres also needs psql on PATH.
* On a VPS, AWS or Kubernetes, terminate TLS at a trusted reverse proxy, preserve the public Host header, disable buffering for SSE, keep the Cache-Control and ETag headers that the server sends, and restrict direct access to the HTTP listener. Set HOST to the internal bind address. Use GET /healthz for process liveness. It does not test licensing. Allow at least 75 seconds for SIGTERM shutdown.
* For local HTTP, set BLASTO_LOCAL_MODE=true and use localhost, a .localhost subdomain, 127.0.0.1 or [::1]. Keep the listener private. Only loopback HTTP may omit Secure on forwarded cookies. Cross-origin browser access requires both origins to be loopback. Local mode retains identity, surface, authorization and billing checks. CORE_SSO_URL must still use HTTPS. A custom identity service must supply cookies compatible with HTTP. Secure cookie prefixes still require HTTPS.
* On Cloudflare use the Worker entry and TENANTS binding in web/wrangler.toml. A Durable Object coordinates each tenant for every STORAGE_BACKEND, so keep the TENANTS binding and its migration. No current v1 operation stores blobs or sends email.

## Storage and mail

Run **one native process per database**, including on Kubernetes with one replica and Recreate updates. Each process owns tenant queues, subscriptions and alarms. Do not share state between replicas.

* STORAGE_BACKEND=hyperdrive and STORAGE_BACKEND=mysql store tenants in MySQL 8 or a compatible database. STORAGE_BACKEND=d1 stores the same tables in D1. The first request creates cc_tenant, cc_snapshot, cc_audit and cc_license. Grant the user permission to create these tables and to select, insert, update and delete their rows. Give each installation its own database. Use native database backups.
* For STORAGE_BACKEND=mysql, set DATABASE_URL to `mysql://user:password@host:3306/database`. Percent-encode reserved characters. The connection requires TLS with a trusted certificate that matches the host. Set NODE_EXTRA_CA_CERTS for a private CA. Add `?sslmode=disable` only on a trusted private network. The server keeps up to ten connections open and closes one after 30 seconds without work, so allow at least ten for each server.
* Each save to MySQL or D1 is one transaction that checks the tenant revision. If the database is unavailable or another process changed the tenant, the API returns HTTP 503 with error storage_unavailable, discards unsaved memory and reloads on the next request. Refresh before retrying a write. A large save first waits in the same tables under a tenant key that starts with stage-. If a save stops halfway, a later large save removes those rows after a day.
* STORAGE_BACKEND=cloudflare keeps tenants in Durable Object storage. Existing Worker installations use it and need no change. Setup does not offer it to new installations.
* STORAGE_BACKEND=sqlite stores a SQLite file per tenant in SQLITE_PATH. Back up the entire directory with the server stopped.
* STORAGE_BACKEND=postgres uses DATABASE_URL with a PostgreSQL URI containing user, password, host, database and optional sslmode. The default is verify-full. Provide a trusted CA for libpq. Grant permission to create and update cc_state. The adapter uses in-memory SQLite and synchronous psql checkpoints of whole tenant tables. It is suitable for small deployments. Large audit histories increase write latency and memory usage. Keep encoded checkpoints under 256 MiB. Restart after a persistence failure. Use native database backups.
* OBJECT_STORAGE_BACKEND=local uses OBJECT_PATH. For s3 configure S3_BUCKET, S3_REGION, S3_ACCESS_KEY and S3_SECRET_KEY. S3_ENDPOINT is the path-style service origin for MinIO or compatible storage. Use HTTPS outside private local development. The server sends each file with a signed link that works for one minute. A file in S3 can have up to 5 GB. Back up objects separately.
* Set EMAIL_FROM and SMTP_HOST. SMTP_SECURE=true uses implicit TLS on port 465 by default. Otherwise port 587 or SMTP_USER requires STARTTLS. For an unauthenticated local relay select a different SMTP_PORT. SMTP_USER and SMTP_PASS sign in, always over TLS with a trusted certificate. Set NODE_EXTRA_CA_CERTS for a private CA.

### Change the database of an existing installation

* From STORAGE_BACKEND=cloudflare to hyperdrive or d1: run setup, then deploy with the same Worker name, TENANTS binding and migration. The first request or alarm for each tenant copies its snapshot, audit history and pending work if the new database has no record of that tenant. The Durable Object copy stays unchanged. License grants are not copied, so Admin must be reachable for the first check-in.
* If you return to cloudflare, tenants reopen the older Durable Object copy. Later changes stay in the external database.
* Between hyperdrive and d1, or between Node backends, there is no automatic copy. Stop the service and move the data yourself. The four cc_ tables have the same columns in MySQL and D1.

## Admin protocol and recovery

Command Center posts license_key and tenant_id (LICENSE_TENANT_ID or, if empty, the tenant of the session) as JSON to /api/v1/licenses/checkin at ADMIN_PUBLIC_URL (default https://admin.blasto.dev). The Worker uses the ADMIN service binding when available and never follows redirects. An answer must arrive within 5 seconds and hold at most 256 KiB, or it counts as an outage. Cached grants are scoped to the check-in URL and license key. The signed field contains a base64url JSON payload and a base64url Ed25519 signature separated by a dot. The signature covers the UTF-8 bytes of the encoded payload.

The signed tenant must match the posted tenant_id and entitlements.products must include command-center or *. Access requires active access, active or grace state, and an issuedAt at most five minutes ahead of the local clock. The ISO timestamp expires_at limits access unless null. Synchronize clocks.

Reads refresh after one minute or at nextCheckInAt, whichever comes first. Writes, provisioning and queued execution check in before proceeding. During network failures or HTTP 3xx, 408, 429 or 5xx responses, a verified grant remains usable until expiry or the end of offlineGraceHours after nextCheckInAt, whichever comes first. LICENSE_OFFLINE_GRACE_HOURS caps grace locally (default 72). Zero requires online verification. These outages preserve the cache and return HTTP 503 (license_unavailable) when no verified grant is usable. Other client errors including HTTP 402 and invalid check-in responses clear cached access.

On suspension the API returns HTTP 402 with error suspended_unpaid, code LICENSE_SUSPENDED and renewUrl. Clients should stop actions and show the renewal link. Health checks remain available. No tenant records are deleted. Retry after payment to obtain a new grant. Pending dispatch retries after one minute.

## Cross-app switcher

Set the public origins of licensed apps with `COMMAND_CENTER_URL`, `CORE_URL` (defaults to `CORE_SSO_URL`), `VIBE_URL`, `PULSE_URL` and `BOTS_URL`. Explicit `ADMIN_PUBLIC_URL` also provides the Admin destination for Core operators. The default license check-in address never supplies a switcher link. A signed license or tenant manifest can override these origins through `instance_urls` keyed by app ID.

Use HTTPS origins without credentials, paths, queries or fragments. With `BLASTO_LOCAL_MODE=true`, switcher destinations can also use HTTP on localhost or 127.0.0.1. License check-in still requires HTTPS. Missing or invalid destinations stay hidden from the entitlements API. Command Center Web always lists all six apps in the 9-dot menu and in the phone Menu, even before sign-in. The links grant no access, because each app checks its own sign-in. On `*.dev.blasto.dev`, missing destinations fall back to the sibling `*.dev.blasto.dev` origin. On `*.blasto.dev`, localhost and other hosts, missing destinations fall back to the production `*.blasto.dev` origin, or to the current localhost origin for Command Center. Use the 9-dot button at the top left, the Menu on a phone, or press Cmd+K or Ctrl+K. Sign out stays on the far right while signed in.
