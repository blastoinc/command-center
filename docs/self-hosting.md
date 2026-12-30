# Self-hosting Command Center Web

This page is for operators and installer developers. If you only want to use Command Center, read [Install Command Center](install.md).

The [stack installer](https://github.com/blastoinc/stack-installer) is intended to handle the steps on this page. It has not been released yet, so operators must complete them manually. [Blasto Node](https://github.com/blastoinc/node-desktop) sets up compute and the AI worker separately.

Command Center is free. It needs no license key, no plan and no account at Blasto, and it sends nothing to a host that Blasto runs. A model provider, Cloudflare or a MySQL host can still charge you for its own service.

## Start with Docker

The image starts with a SQLite database in the /data volume and needs no settings:

```sh
docker run -d --name command-center -p 127.0.0.1:8080:8080 -v command-data:/data ghcr.io/blastoinc/command-center:latest
curl --fail http://127.0.0.1:8080/healthz
```

The image is available after its first release, once the owner of this repository makes it public. You can also build it from a checkout:

```sh
docker build -t command-center .
```

Nobody can sign in until you connect Blasto Core. Put the settings below in a private .env file and add `--env-file .env -e HOST=0.0.0.0` to `docker run`. You can also use the [Compose file](../docker-compose.yml) with Docker Compose 2.24 or newer. It reads .env if there is one.

## Settings

Copy [.env.example](../.env.example) to a private .env file. Set CORE_SSO_URL and CORE_SSO_CLIENT_SECRET, as described in [Browser sign-in](#browser-sign-in). Bearer tokens that Core issues to the desktop and mobile apps (`command-center-desktop` and `command-center-mobile`) are accepted without further settings. For one more bearer client with its own client ID, also set SSO_CLIENT_ID. Without CORE_SSO_URL, bearer tokens also need SSO_ISSUER_URL, because there is no default issuer. An existing deployment without Core sign-in can keep IDENTITY_URL, an HTTPS origin serving GET /session using the browser cookie or Authorization header. See the [authentication and model settings](../README.md) for required claims, surface binding, ASTRA_URL and ADAPTERS_URL.

### Upgrade from a version that needed a license

Back up storage, then deploy the new version. You can remove BLASTO_LICENSE_KEY, LICENSE_TENANT_ID, LICENSE_ED25519_PUBLIC_KEY, LICENSE_OFFLINE_GRACE_HOURS, ADMIN_PUBLIC_URL and the ADMIN service binding. If they stay, Command Center ignores them. It also leaves the old license and cc_license tables as they are and no longer reads or writes them.

If you set SSO_CLIENT_ID without CORE_SSO_URL or SSO_ISSUER_URL, set SSO_ISSUER_URL to your issuer before you upgrade. Earlier versions used https://auth.blasto.dev there.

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
3. In Core, give each person a `command_center` role. Core owners already have access. `tenant_id` in the scopes of `apps.command_center` selects the tenant whose data that person sees. Core sends `default` without it. Do not change it for an existing installation, because each tenant has its own data.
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
3. Set the Core settings described in [Browser sign-in](#browser-sign-in). On Workers, store secrets in the Worker secret store. On Node, keep them in a private .env file. On Node with MySQL or PostgreSQL, also set DATABASE_URL.
4. Keep secrets out of command output and logs.
5. For an existing installation, keep the current STORAGE_BACKEND unless the user asks to change it. Follow [Change the database of an existing installation](#change-the-database-of-an-existing-installation).

## Deployment

* With Docker Compose, run `docker compose pull` and `docker compose up -d --no-build` to use `ghcr.io/blastoinc/command-center:latest`. No registry sign-in is needed. Set COMMAND_CENTER_IMAGE to one version tag or digest to choose when you update. To build from a checkout, run `docker compose up -d --build`. The service publishes port 8080 on loopback. Preserve the named /data volume. Never distribute the build stage. Minification and disabled source maps reduce exposure, but executable JavaScript remains inspectable.
* For native deployment, use Node 22.13 or newer in the 22 series. In CI, use the web dependencies and the Vite and esbuild commands in the Dockerfile. Deploy server.mjs and dist together. Run `node --env-file=.env server.mjs` from their directory as an unprivileged user. Set SQLITE_PATH and OBJECT_PATH to writable directories. Postgres also needs psql on PATH.
* On a VPS, AWS or Kubernetes, terminate TLS at a trusted reverse proxy, preserve the public Host header, disable buffering for SSE, keep the Cache-Control and ETag headers that the server sends, and restrict direct access to the HTTP listener. Set HOST to the internal bind address. Use GET /healthz for process liveness. Allow at least 75 seconds for SIGTERM shutdown.
* For local HTTP, set BLASTO_LOCAL_MODE=true and use localhost, a .localhost subdomain, 127.0.0.1 or [::1]. Keep the listener private. Only loopback HTTP may omit Secure on forwarded cookies. Cross-origin browser access requires both origins to be loopback. Local mode retains identity, surface and authorization checks. CORE_SSO_URL must still use HTTPS. A custom identity service must supply cookies compatible with HTTP. Secure cookie prefixes still require HTTPS.
* On Cloudflare use the Worker entry and TENANTS binding in web/wrangler.toml. A Durable Object coordinates each tenant for every STORAGE_BACKEND, so keep the TENANTS binding and its migration. No current v1 operation stores blobs or sends email.

## Storage and mail

Run **one native process per database**, including on Kubernetes with one replica and Recreate updates. Each process owns tenant queues, subscriptions and alarms. Do not share state between replicas.

* STORAGE_BACKEND=hyperdrive and STORAGE_BACKEND=mysql store tenants in MySQL 8 or a compatible database. STORAGE_BACKEND=d1 stores the same tables in D1. The first request creates cc_tenant, cc_snapshot and cc_audit. Grant the user permission to create these tables and to select, insert, update and delete their rows. Give each installation its own database. Use native database backups.
* For STORAGE_BACKEND=mysql, set DATABASE_URL to `mysql://user:password@host:3306/database`. Percent-encode reserved characters. The connection requires TLS with a trusted certificate that matches the host. Set NODE_EXTRA_CA_CERTS for a private CA. Add `?sslmode=disable` only on a trusted private network. The server keeps up to ten connections open and closes one after 30 seconds without work, so allow at least ten for each server.
* Each save to MySQL or D1 is one transaction that checks the tenant revision. If the database is unavailable or another process changed the tenant, the API returns HTTP 503 with error storage_unavailable, discards unsaved memory and reloads on the next request. Refresh before retrying a write. A large save first waits in the same tables under a tenant key that starts with stage-. If a save stops halfway, a later large save removes those rows after a day.
* STORAGE_BACKEND=cloudflare keeps tenants in Durable Object storage. Existing Worker installations use it and need no change. Setup does not offer it to new installations.
* STORAGE_BACKEND=sqlite stores a SQLite file per tenant in SQLITE_PATH. Back up the entire directory with the server stopped.
* STORAGE_BACKEND=postgres uses DATABASE_URL with a PostgreSQL URI containing user, password, host, database and optional sslmode. The default is verify-full. Provide a trusted CA for libpq. Grant permission to create and update cc_state. The adapter uses in-memory SQLite and synchronous psql checkpoints of whole tenant tables. It is suitable for small deployments. Large audit histories increase write latency and memory usage. Keep encoded checkpoints under 256 MiB. Restart after a persistence failure. Use native database backups.
* OBJECT_STORAGE_BACKEND=local uses OBJECT_PATH. For s3 configure S3_BUCKET, S3_REGION, S3_ACCESS_KEY and S3_SECRET_KEY. S3_ENDPOINT is the path-style service origin for MinIO or compatible storage. Use HTTPS outside private local development. The server sends each file with a signed link that works for one minute. A file in S3 can have up to 5 GB. Back up objects separately.
* Set EMAIL_FROM and SMTP_HOST. SMTP_SECURE=true uses implicit TLS on port 465 by default. Otherwise port 587 or SMTP_USER requires STARTTLS. For an unauthenticated local relay select a different SMTP_PORT. SMTP_USER and SMTP_PASS sign in, always over TLS with a trusted certificate. Set NODE_EXTRA_CA_CERTS for a private CA.

### Change the database of an existing installation

* From STORAGE_BACKEND=cloudflare to hyperdrive or d1: run setup, then deploy with the same Worker name, TENANTS binding and migration. The first request or alarm for each tenant copies its snapshot, audit history and pending work if the new database has no record of that tenant. The Durable Object copy stays unchanged.
* If you return to cloudflare, tenants reopen the older Durable Object copy. Later changes stay in the external database.
* Between hyperdrive and d1, or between Node backends, there is no automatic copy. Stop the service and move the data yourself. The cc_tenant, cc_snapshot and cc_audit tables have the same columns in MySQL and D1.

## Cross-app switcher

Set the public origins of your apps with `COMMAND_CENTER_URL`, `CORE_URL` (defaults to `CORE_SSO_URL`), `VIBE_URL`, `PULSE_URL` and `BOTS_URL`. The tenant manifest from Core can override these origins through `instance_urls` keyed by app ID.

Use HTTPS origins without credentials, paths, queries or fragments. With `BLASTO_LOCAL_MODE=true`, switcher destinations can also use HTTP on localhost or 127.0.0.1. An app without a valid destination stays hidden. The 9-dot menu and the phone Menu show Command Center at its current address before sign-in, and every app with a destination after sign-in. The links grant no access, because each app checks its own sign-in. Only pages on `*.blasto.dev` and `*.dev.blasto.dev` also link to the sibling apps on the same domain. Use the 9-dot button at the top left, the Menu on a phone, or press Cmd+K or Ctrl+K. Sign out stays on the far right while signed in.

## New versions, bugs and requests

Command Center never looks for new versions by itself. See the [releases](https://github.com/blastoinc/command-center/releases) and [blasto.dev/updates](https://blasto.dev/updates/) for what changed, then pull or build the new version. Report a bug or request a feature at [blastoinc/bugs](https://github.com/blastoinc/bugs).
