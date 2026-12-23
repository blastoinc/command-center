# Self-hosting Command Center Web

This page is for operators and installer developers. If you only want to use Command Center, read [Install Command Center](install.md).

The [stack installer](https://github.com/blastoinc/stack-installer) is intended to handle the steps on this page. It has not been released yet, so operators must complete them manually. [Blasto Node](https://github.com/blastoinc/node-desktop) sets up compute and the AI worker separately.

## Before rollout

Confirm that Blasto Admin supports the check-in protocol below and obtain the base64url-encoded SPKI DER Ed25519 public key through a trusted channel. This repository contains the client side only. An incompatible endpoint or missing key will lock tenant access. Back up storage before deploying. Configure the same key and Admin origin on existing Workers. Durable Objects retain their existing snapshot and audit tables.

Copy [.env.example](../.env.example) to a private .env file. Set BLASTO_LICENSE_KEY (the secret issued by Admin), LICENSE_ED25519_PUBLIC_KEY and IDENTITY_URL. The latter is an HTTPS origin serving GET /session using the browser cookie or Authorization header. Provide sign-in through your identity service. The API forwards successful session cookies and does not issue identities. For Core bearer clients configure SSO_CLIENT_ID and optionally SSO_ISSUER_URL. See the [authentication and model settings](../README.md) for required claims, surface binding, ASTRA_URL and ADAPTERS_URL.

## Browser sign-in on Workers

The identity Worker in identity/ is the service that web/wrangler.toml binds as IDENTITY. Deploy it before the web Worker. From the web directory in CI:

```sh
npx wrangler deploy --config ../identity/wrangler.toml
```

Wrangler bundles and minifies this Worker without source maps. The `command-center-d1-bundle` CI artifact includes the same build as identity/index.js. To deploy that file without rebuilding it, pass its path to `wrangler deploy` with `--no-bundle` and the same `--config`.

1. Set LICENSE_TENANT_ID to the tenant in the signed license. The default is `default`. A different value results in HTTP 402.
2. Set BLASTO_INVITE_SERVICE_SECRET as a Worker secret to require an invite. **Without it, the first visitor to reach the site can create the owner account.** Set it, or restrict access to the site, before you publish the domain.
3. Open the site and create the owner. Setup closes permanently after that. There is no password reset.

The Worker has no public route. It stores the owner, a salted PBKDF2 password hash and hashed session tokens in its own Durable Object. Sessions last 24 hours.

On Node or Docker, the server forwards GET /session and /api/auth/* to IDENTITY_URL. An identity service without the /api/auth routes must provide its own sign-in page.

## Choose a database

On Workers, choose Hyperdrive with MySQL (recommended) or D1. On Node or Docker, connect to MySQL directly.

From a checkout, run setup with Node 22:

```sh
node scripts/setup.mjs
```

Setup asks where Command Center Web will run, then which database to use. It edits web/wrangler.toml for Workers or .env for Node and Docker. It does not create resources, copy data or deploy.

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

An installer should ask the end user only for the database choice and, when needed, a domain. It must handle the rest without asking the user to paste keys:

1. Create the database resource. For Hyperdrive, disable caching.
2. Run `scripts/setup.mjs` with `--runtime`, `--database` and, on Workers, `--id`. Setup never accepts a connection string or another secret.
3. Set the license key, the trusted Admin public key and the identity settings described in [Before rollout](#before-rollout). On Workers, store secrets in the Worker secret store. On Node, keep them in a private .env file. On Node with MySQL or PostgreSQL, also set DATABASE_URL.
4. Keep secrets out of command output and logs.
5. For an existing installation, keep the current STORAGE_BACKEND unless the user asks to change it. Follow [Change the database of an existing installation](#change-the-database-of-an-existing-installation).

## Deployment

* For a private Docker Hub image, authenticate to the registry, set COMMAND_CENTER_IMAGE to the approved image tag or digest, then use `docker compose pull` and `docker compose up -d --no-build`. To build from a checkout in CI, use `docker compose up -d --build --pull never` with the base image available. The service publishes port 8080 on loopback. Preserve the named /data volume. Never distribute the build stage. Minification and disabled source maps reduce exposure, but executable JavaScript remains inspectable.
* For native deployment, use Node 22.13 or newer in the 22 series. In CI, use the web dependencies and the Vite and esbuild commands in the Dockerfile. Deploy server.mjs and dist together. Run `node --env-file=.env server.mjs` from their directory as an unprivileged user. Set SQLITE_PATH and OBJECT_PATH to writable directories. Postgres also needs psql on PATH.
* On a VPS, AWS or Kubernetes, terminate TLS at a trusted reverse proxy, preserve the public Host header, disable buffering for SSE, and restrict direct access to the HTTP listener. Set HOST to the internal bind address. Use GET /healthz for process liveness. It does not test licensing. Allow at least 75 seconds for SIGTERM shutdown.
* For local HTTP, set BLASTO_LOCAL_MODE=true and use localhost, a .localhost subdomain, 127.0.0.1 or [::1]. Keep the listener private. Only loopback HTTP may omit Secure on forwarded cookies. Cross-origin browser access requires both origins to be loopback. Local mode retains identity, surface, authorization and billing checks. Identity must supply cookies compatible with HTTP. Secure cookie prefixes still require HTTPS.
* On Cloudflare use the Worker entry and TENANTS binding in web/wrangler.toml. A Durable Object coordinates each tenant for every STORAGE_BACKEND, so keep the TENANTS binding and its migration. R2 and send_email wrappers in worker/adapters/bindings.ts accept a bucket and a sender binding with the platform EmailMessage constructor. No current v1 operation stores blobs or sends email.

## Storage and mail

Run **one native process per database**, including on Kubernetes with one replica and Recreate updates. Each process owns tenant queues, subscriptions and alarms. Do not share state between replicas.

* STORAGE_BACKEND=hyperdrive and STORAGE_BACKEND=mysql store tenants in MySQL 8 or a compatible database. STORAGE_BACKEND=d1 stores the same tables in D1. The first request creates cc_tenant, cc_snapshot, cc_audit and cc_license. Grant the user permission to create these tables and to select, insert, update and delete their rows. Give each installation its own database. Use native database backups.
* For STORAGE_BACKEND=mysql, set DATABASE_URL to `mysql://user:password@host:3306/database`. Percent-encode reserved characters. The connection requires TLS with a trusted certificate that matches the host. Set NODE_EXTRA_CA_CERTS for a private CA. Add `?sslmode=disable` only on a trusted private network.
* Each save to MySQL or D1 is one transaction that checks the tenant revision. If the database is unavailable or another process changed the tenant, the API returns HTTP 503 with error storage_unavailable, discards unsaved memory and reloads on the next request. Refresh before retrying a write.
* STORAGE_BACKEND=cloudflare keeps tenants in Durable Object storage. Existing Worker installations use it and need no change. Setup does not offer it to new installations.
* STORAGE_BACKEND=sqlite stores a SQLite file per tenant in SQLITE_PATH. Back up the entire directory with the server stopped.
* STORAGE_BACKEND=postgres uses DATABASE_URL with a PostgreSQL URI containing user, password, host, database and optional sslmode. The default is verify-full. Provide a trusted CA for libpq. Grant permission to create and update cc_state. The adapter uses in-memory SQLite and synchronous psql checkpoints of whole tenant tables. It is suitable for small deployments. Large audit histories increase write latency and memory usage. Keep encoded checkpoints under 256 MiB. Restart after a persistence failure. Use native database backups.
* OBJECT_STORAGE_BACKEND=local uses OBJECT_PATH. For s3 configure S3_BUCKET, S3_REGION, S3_ACCESS_KEY and S3_SECRET_KEY. S3_ENDPOINT is the path-style service origin for MinIO or compatible storage. Use HTTPS outside private local development. Back up objects separately.
* Set EMAIL_FROM and SMTP_HOST. SMTP_SECURE=true uses implicit TLS on port 465 by default. Otherwise port 587 or SMTP_USER requires STARTTLS. For an unauthenticated local relay select a different SMTP_PORT. SMTP_USER and SMTP_PASS enable AUTH PLAIN over TLS.

### Change the database of an existing installation

* From STORAGE_BACKEND=cloudflare to hyperdrive or d1: run setup, then deploy with the same Worker name, TENANTS binding and migration. The first request or alarm for each tenant copies its snapshot, audit history and pending work if the new database has no record of that tenant. The Durable Object copy stays unchanged. License grants are not copied, so Admin must be reachable for the first check-in.
* If you return to cloudflare, tenants reopen the older Durable Object copy. Later changes stay in the external database.
* Between hyperdrive and d1, or between Node backends, there is no automatic copy. Stop the service and move the data yourself. The four cc_ tables have the same columns in MySQL and D1.

## Admin protocol and recovery

Command Center posts license_key and tenant_id as JSON to /api/v1/licenses/checkin at ADMIN_PUBLIC_URL (default https://admin.blasto.dev). The signed field contains a base64url JSON payload and a base64url Ed25519 signature separated by a dot. The signature covers the UTF-8 bytes of the encoded payload.

The signed tenant must match and entitlements.products must include command-center or *. Access requires active access, active or grace state, and an issuedAt no later than now. The ISO timestamp expires_at limits access unless null. Synchronize clocks.

Reads refresh after one minute or at nextCheckInAt, whichever comes first. Writes, provisioning and queued execution check in before proceeding. During network failures or HTTP 5xx, a verified grant remains usable until expiry or the end of offlineGraceHours after nextCheckInAt, whichever comes first. LICENSE_OFFLINE_GRACE_HOURS caps grace locally (default 72). Zero requires online verification. A signed HTTP 402 suspension, other client errors and invalid responses clear cached access. There is no initial offline activation.

On suspension the API returns HTTP 402 with error suspended_unpaid, code LICENSE_SUSPENDED and renewUrl. Clients should stop actions and show the renewal link. Health checks remain available. No tenant records are deleted. Retry after payment to obtain a new grant. Pending dispatch retries after one minute.
